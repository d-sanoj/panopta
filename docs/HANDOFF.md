# Panopta handoff

Written December 2026 so another agent (Codex) can continue without the earlier conversations.
Start with `AGENTS.md` (rules and commands), then this file, then `docs/TODO.md` (the work queue).
Last brought up to date on December 22, 2026. Dated reviews and earlier handoffs are in `docs/archive/`; read
them as history, not as the current state.

## What the product is

A browser globe at `/` (CesiumJS, real terrain and imagery) showing live public data: about 400 layers
(aircraft, ships, satellites, weather, quakes, fires, cameras, news, radio, infrastructure, transit, rail,
routes and trails; `GET /api/v1/layers` lists them, with data, tile and reference rows told apart by `mode`),
plus tools: an AI assistant, recent satellite imagery, an imagery time machine with a swipe compare,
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
  satellite ride and feature labels are wired into the globe. Realtime voice is optional
  and loopback-only. `scripts/smoke.py` contains individual checks and writes screenshots to `scripts/out/`. After a failed
  check the next one starts on a fresh page. The globe draws only on request: anything that needs frames to finish
  (tiles being unpacked, a moving layer) must hold a pace in `earth.governor` and let it go when done.
- A city, national or worldwide 3D model that refuses, takes over 30 s or keeps failing tile by tile is replaced by the
  generated buildings (`unavailable` and `standInHere` in `scene.js`). City and national models are tried again every two
  minutes while the camera moves there.

## December 9 second pass (parity gaps)

- Overture buildings (keyless PMTiles reader, disk cache) where OSM is thin; procedural aircraft
  (9 kinds) and ship (7 kinds) glTF models chosen from ICAO type, ADS-B category and AIS ship type;
  ships near the camera become models at the sea surface (`fleet.js`).
- `robust.js`: device budget (tile caches and model counts by memory/cores), retrying imagery and terrain
  requests, and a frame-rate monitor that steps detail down and back up.
- Eight interface languages with a picker (`i18n.js`, `i18n/*.json`), right-to-left Arabic, and the
  assistant replies in the interface language.
- Keys panel can test and save keys to `.env` from this machine only (`key_store.py`).
- Gemini Live voice, pointer context, cost meter; shared drawings and an event stream on the annotation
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
| 19 Command bar | 6357402 | Removed: `commands.js` read plain commands without a model. Every request now goes to the AI (see The assistant below). |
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
| 24 Analyst queries | d5abcad | Replaced by the assistant's `query_data`. `analyst.js`: "how many X near Y", superlatives, "which of those is …" over loaded features, as the `analyst_query` action the AI's code calls. |
| 23 Realtime voice | e418c4b | Spending guards on the existing voice mode: `REALTIME_SESSIONS_PER_HOUR` (default 20), hang-up after 90 s of silence. |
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
  answers, and the Street View consent flow with Google stubbed out); no live microphone voice session.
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
| WorldPop, WorldCover | `services/rasters.py`, `/population`, `/tiles/worldpop`, `/tiles/worldcover` | WMS proxy (no CORS upstream), counts by radius (assistant tool `population_near`), and land cover rendered from the AWS COGs. |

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

- **Assistant rebuilt** around a tool loop on the open map (the same tools for typed requests, voice and MCP);
  see [Assistant workspace](ASSISTANT-WORKSPACE.md).
- **Buildings** stand on the drawn ground (`building-ground.js`), heights come from data before guesses
  (`estimateHeights` in `building-mesh.js`), and the destination's buildings are prepared during a flight.
- **Layout:** desktop only; glass pill rows at the top and bottom edges, one bar for search and the assistant,
  the workspace dock and map controls in one row. New logo (`panopta.svg`, curling `panopta-loading.svg`;
  `busy.js` curls the corner mark while something loads).
- **Bundled data refresh** (`app/services/refresh/`, status at `GET /api/v1/data/refresh`): cities, airports,
  landmarks, cameras, transit feeds and the map library's provider checks are rebuilt into `.cache/data`.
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
- **Housekeeping:** all 14 interface languages complete; the keys panel names the real cost of each key
  (OpenAI is paid per use; Gemini has a free tier); Python packages updated (FastAPI 0.168, sse-starlette 4,
  pyarrow 27); the unused Cesium builds (`Cesium.js`, `index.cjs`) and `panopta-monogram.webp` removed.

## CI/CD (December 11)

Workflows live in `.github/workflows/`; the README's "CI and releases" table says what runs where.
- `ci.yml` is also a reusable workflow (`workflow_call`): `release.yml` runs it before publishing anything.
- The end-to-end job runs only the checks in `CORE_CHECKS` (`ci.yml`): ones that depend on this server and
  its bundled data. Add a new check there only if it needs no third-party service; everything else is
  covered nightly. On Linux `scripts/smoke.py` renders with SwiftShader; `SMOKE_GPU=software` does the same
  on a Mac (it is CPU-heavy: the Mac's fans spin up, so do not run the whole suite that way locally).
- On GitHub Actions the smoke runner writes `::error` annotations and a results table to the job summary.
- Lint rules are in `pyproject.toml` `[tool.ruff]`: mistakes only (pyflakes, bugbear, syntax), not style.
- The Dockerfile's uv must read `uv.lock` (format revision 5 needs uv 0.13 or later).
- The workflows trigger only for `main` (push, pull request, schedule). Work on `duetedits_feature` is not
  checked by them until it reaches `main`. On December 22 the latest nightly end-to-end and Security runs on
  `main` had failed; their logs are on the repository's Actions page.

## Architecture

```
app/main.py                FastAPI app, lifespan (shared FeedClient, startup prefetch), JSON error handler
app/controllers/           HTTP routes, all under /api/v1 (pages.py serves the globe page at /)
  layers.py                layer catalog and features, aircraft, satellites, wind, routes, imagery,
                           sky, places (geocoding), regions (outlines), tiles proxies
  globe.py                 globe config (/globe), keys list, country facts, Esri Wayback releases
  premium.py               keyed tile proxies and the assistant (POST /assistant)
  media.py, tiles3d.py     image/HLS proxy (CORS), Google 3D tiles proxy (key stays on the server)
  annotations.py           small shared pin board used by the MCP server
  streetview.py            Street View nearest panorama (free metadata lookup)
app/services/feeds/        one module per family of upstream feeds; http.py = FeedClient (httpx, LRU cache,
                           in-flight de-duplication, stale-on-error); catalog.py = the layer registry
app/services/              places (bundled gazetteer), recent_imagery (STAC/CMR + rio-tiler),
                           ephemeris (Astronomy Engine), buildings (OSM roofs), keys (key registry)
app/data/                  bundled data: cities, airports, camera packs, infrastructure, transit sources
app/mcp_server.py          MCP server over stdio or local HTTP, 59 tools, all on the shared capabilities
app/services/agent.py      the assistant: how it works, its tools, one model turn; lookup.py (names), geography.py (outlines)
app/services/capabilities.py  one registry of abilities for chat, voice, MCP and the app; live.py shares an open map
app/services/tracks.py     vessel trails recorded from the AIS layers (for get_vessel_track)
app/views/templates/earth.html   the only page
app/views/static/earth/    the browser app (ES modules, no build step)
  main.js       boot, selection (ring, info panel), wiring of every module, window.earth for debugging
  scene.js      Cesium viewer, imagery, terrain, lighting, photoreal 3D tiles, flyTo helpers
  layers.js     layer engine (fetch, refresh, draw billboards/lines/polygons, filters, lift to terrain)
  air.js        aircraft (billboards, 3D models near the camera, follow cam, route bows)
  space.js      satellites (SGP4 positions from the server, orbits, ride-along)
  planets.js    Sun, Moon, planets from /sky
  assistant.js  assistant bar: sends text + view context to POST /assistant, runs returned tool calls
                (ACTIONS table); results.js shows search results in the right-hand box
  net.js        getJSON (safe JSON fetch) and resolvePlace (geocode with model coordinate hints)
  nav.js        zoom/tilt controls, 2D/3D toggle, directions
  ui.js         drawers, settings, keys panel, foot-of-map pills (sidebar.js lists the layers, workspace-dock.js is the dock)
  info.js, viewshed.js, timemachine.js, weather.js, traffic.js(+worker), buildings.js, terrain.js(+worker),
  scenes.js (share links, orbit), optics.js, models.js, icons.js, sky.js (GPU line renderer, NOT astronomy)
  boot.js       boot stages on the splash (timings in window.earth.boot)
  agent.js      the assistant's loop and memory; agent-tools.js (its tools), globe-results.js (exact rows on the globe),
                canvas.js (anything it draws), figure.js (charts), code-runner.js + agent-sandbox.js (its own code)
  sonar.js, relief.js, adsb.js + sdr.js + sdr.worker.js (browser SDR)
```

### The assistant

**Current flow:** the model works in a loop: it calls tools, the page carries them out on the open map and says what really happened, and the model goes on until it is done. Nothing in the app reads or routes the request. It can draw anything on the globe, with its own symbols and with code that runs in a sealed worker. Ask, voice and MCP use the same tools. Without a ready model, search finds places and switches one layer, and nothing else (`basic.py`, `basic.js`). [Assistant workspace](ASSISTANT-WORKSPACE.md) describes all of it, what it replaced and how to check it. The paragraphs below describe the parts it was built on.

`app/services/feeds/premium.py` holds the system prompt and shared tool schemas for text and realtime
voice. Fully parsed commands such as current weather and directions run in the browser without a
model. Other typed requests send a compact view, selection and layer summary. The browser executes the
model's map tools and returns their bounded results, including failed actions, for the next step and
final answer. The assistant can discover the layer catalog and sample snapshots through the existing
feed cache, including layers that are off. Neither discovery nor sampling changes the map.

**Exact requests** ("cameras in Texas", "flights from the USA to India", "earthquakes in Chile")
are one action, `show_on_map`. The plan step fills in a small search; `POST /assistant/find`
(`services/finder.py`) runs it on the cached feeds without turning layers on, and keeps the matches on a scratchpad for
30 minutes so "only the Air India ones" narrows the same list. `assistant.js` (`showOnMap`) pins just the matches
(`layers.pin`), hides the other data layers until the results close, and always flies there: one
flight is followed, several are listed. The search plan is data: the server runs nothing from it.

**Control catalog.** Every button, switch, slider, list and field carries `data-control="<id>"`, its name in `app/views/static/earth/control-catalog.js` (tagged with `control(id, node)` from `controls.js`, or a `"data-control"` attribute). Each entry says what the control does, what using it takes, and which assistant actions already do the same. `tests/js/controls.test.mjs` fails when a control has no name, a name has no entry, or an entry names an action that does not exist; the smoke check `every_control_is_named` does the same on screen. `node scripts/controls_report.mjs` writes `docs/CONTROLS.md`, the list of what the assistant cannot operate yet. The assistant operates these controls by name through the Operator (see The page's dispatcher below).

**The page's dispatcher.** Every request goes to the AI when one is ready; nothing decides in front of it (no phrase tables, keyword commands or word matching; the owner's rule). `dispatch.js` is the one way a checked plan, a voice session or a connected app reaches the page: an action from the server's list (`GET /assistant/actions`) with the arguments that list allows, or a control from the catalog through the Operator (`agent-operator.js`), which opens the control's panel, refuses controls the catalog leaves to the person and holds confirm controls until a later request. The search box (`searchbox.js`) puts a result first only when its name is what was typed and otherwise offers the assistant first, and a hands-free conversation ends when the AI calls `stop_listening`, however the person says it. Tests: `tests/js/agents.test.mjs`, `tests/js/plan.test.mjs`, `tests/test_model.py`, smoke `a_plan_can_only_do_listed_things`, `without_ai_only_places_and_switches`, `two_countries_are_one_answer` and `agent_understands_misspellings` (real local model).

(An earlier version let the model write JavaScript for a sandbox. The measurements below are from that version.)

Measured on an Apple M5 (16 GB), 20 misspelled requests scored against the globe and the live data (seven of them questions over layer data): qwen3:4b-instruct got 16 to 18 right with a median of 2.3 s, qwen3:8b 16 to 17 with a median of 4.4 s, so the 4B stays the default (`PANOPTA_LOCAL_MODEL=qwen3:8b` switches; the 8B kept closer to the data it read, the 4B once invented a temperature). The instructions are about 8,300 tokens in a 16k context, read once (6 to 10 s) and reused. What raised the scores was the app, not the model size: plain arguments, controls written as calls, field names code can use (`depth_km`, accepted by `analyst_query` too), argument checks that name the allowed choices, and the layer fields shown after a read. Both still slip on some data questions ("undefined people", deepest confused with strongest).

**Traffic on the ground and at junctions.** Road heights come from AWS elevation tiles (sea level), but Cesium World Terrain and Re:Earth draw ellipsoid heights, tens of metres apart (the geoid: about 27 m in Dallas, 60 to 100 m in India), so cars hovered above the streets. Each road tile now learns its own offset from what its vehicles measure under them (`learnDrop` in `traffic.js`, the median of recent drops, ignoring impossible ones from terrain still coarse), and each vehicle follows the drawn ground within 40 m of it. In `traffic-sim.js` movements that do not cross share a junction (a queue following its leader, opposite approaches going straight or turning to their own kerb, the two carriageways of a divided road), an approach that has waited 6 simulated seconds gets its turn, and a vehicle that cannot move for 90 simulated seconds leaves the road, as dedicated traffic simulators do. Downtown Dallas: half the cars stood still before, about 30% after (smoke `traffic_sits_on_the_ground_and_flows`).

Local browsers default to Ollama. The app starts or reuses the local service, provisions the model in
the background and keeps Gemini and OpenAI available through the provider menu.
`ASSISTANT_PROVIDER` picks the preferred configured cloud provider for callers that leave the choice open. After tool execution, the server keeps the same provider and preserves its native
transcript. Continuation tokens are single-use, expire after three minutes and live in the current
process. A deployment with multiple workers needs affinity or shared continuation storage. A turn
allows up to four tool batches and eight calls per batch. The chat shows source links when tool
results carry provenance.

### Keys

All optional; see `.env.example` and `app/services/keys.py`. Important ones: `GEMINI_API_KEY` or
`OPENAI_API_KEY` (assistant), `CESIUM_ION_TOKEN` (free for personal non-commercial use: photoreal Google
3D tiles via ion, Cesium World Terrain, OSM Buildings), `GOOGLE_MAPS_API_KEY` (metered photoreal tiles and
geocoding), `OPENSKY_*`, `TOMTOM_API_KEY`, `FIRMS_MAP_KEY`, `PLANET_API_KEY`, `SENTINEL_HUB_*`.
The owner's `.env` currently has the Gemini key and `ASSISTANT_PROVIDER=gemini`; photoreal keys are empty,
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
  - The assistant said there is no traffic simulation (it is the `traffic_simulation` action, not a layer).
    `find_capability` now lists `other_kinds_that_fit`; whether `look_at_map` reports a running simulation was
    not rechecked.
  - The full assistant question sets (`scripts/assistant_eval.py`) have never been completed, and realtime voice
    has only been tried with a stand-in.
- Not checked in a browser on December 22: the completed translations, the removal of the unused Cesium builds
  and the package updates (the Python and browser-module unit tests pass; `scripts/smoke.py` was not run).
  In a sandbox without free network, `tests/test_capabilities.py::test_a_connected_app_gets_the_tools_and_uses_them_on_that_map`
  hangs both before and after the package update; it passed in the December 22 review's run.
- Earlier work (December 9 to 11), since committed:
  - `/places`: Photon and OpenStreetMap Nominatim in parallel (first with results wins, 7 s cap each),
    `near=lat,lon` ranking, 404 JSON when nothing matches; `FeedError` messages kept through the cache.
  - `app/main.py`: catch-all exception handler that answers JSON (no bare text 500s).
  - `net.js` (new): `getJSON` used by every module; `resolvePlace` with model hints.
  - Assistant tools take coordinate hints; regions are checked against them and fall back to a box;
    photoreal without a key falls back to OSM buildings; leaked `[did: …]` text stripped from replies.
  - `AGENTS.md`, `docs/HANDOFF.md`, `docs/TODO.md`, `scripts/smoke.py`.
  - Offline place search indexes 211,976 bundled Wikidata landmark records from
    `app/data/places/landmarks.json.gz`. It matches names and aliases, ranks ambiguous matches using
    proximity and notability, and uses the remote geocoders only when the bundled data has no match.
    Full and short plus codes, MGRS, and WGS84 UTM work locally. The `landmark_search` smoke check
    covers the API, the search box, and the assistant's fly-to action.
  - A country after the name ("Hyderabad, Pakistan", "Hyderabad in Pakistan", "Paris France") keeps only that
    country's matches (`country_scope` in `places.py`, names from `app/data/places/countries.json`, CLDR in the
    interface's languages). Before, an airport's alias won and plain "Hyderabad" meant India. It applies only
    when the whole text names nothing exactly ("New Mexico" stays the state), and a country with no such place
    ("Atlanta, Georgia") goes on to the remote geocoders.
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

