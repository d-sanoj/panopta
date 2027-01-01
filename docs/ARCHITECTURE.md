# How Panopta is built

FastAPI serves one page and its data; the page draws the globe with CesiumJS, in plain ES modules without a build step.
[`AGENTS.md`](../AGENTS.md) has the rules and commands, [`TODO.md`](TODO.md) the open work.

## The code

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
                           buildings (OSM roofs), keys (key registry)
app/data/                  bundled data: cities, airports, camera packs, infrastructure, transit sources
app/mcp_server.py          MCP server, 62 tools, all on the shared capabilities; served by the web app at /mcp, or alone over stdio or HTTP
app/controllers/mcp.py     /mcp and the add-on for the Claude app (services/addon.py, data/addon/); this computer only
app/services/map_tools.py  the tools and actions of an open map, as a connected app is told them; jobs.py and rules.py (the steps of a job)
app/services/capabilities.py  one registry of abilities for MCP and the app; live.py shares an open map, talk.py keeps what is said on it
app/services/tracks.py     vessel trails recorded from the AIS layers (for get_vessel_track)
app/views/templates/earth.html   the only page
app/views/static/earth/    the browser app (ES modules, no build step)
  main.js       boot, selection (ring, info panel), wiring of every module, window.earth for debugging
  scene.js      Cesium viewer, imagery, terrain, lighting, photoreal 3D tiles, flyTo helpers
  layers.js     layer engine (fetch, refresh, draw billboards/lines/polygons, filters, lift to terrain)
  air.js        aircraft (billboards, 3D models near the camera, follow cam, route bows)
  space.js      satellites (SGP4 positions from the server, orbits, ride-along)
  map-control.js  what a connected app can do with the open map (ACTIONS table); results.js shows matches in the right-hand box
  connect.js    the MCP pill and its drop: copy or replace the prompt, and the connection; ask.js (the chat with the connected app: its steps, drawings and answers); live.js (the link to the server),
                liquid.js (the glass drop's shape, springs and light) and liquid-worker.js (the thread it is drawn on)
  searchbox.js  the search box; basic.js (places and one layer's switch)
  net.js        getJSON (safe JSON fetch) and resolvePlace (geocode)
  nav.js        zoom/tilt controls, 2D/3D toggle, directions
  ui.js         drawers, settings, keys panel, foot-of-map pills (sidebar.js lists the layers, workspace-dock.js is the dock)
  info.js, viewshed.js, timemachine.js, weather.js, traffic.js(+worker), buildings.js, terrain.js(+worker),
  scenes.js (share links, orbit), optics.js, models.js, icons.js, sky.js (GPU line renderer)
  boot.js       boot stages on the splash (timings in window.earth.boot)
  map-tools.js  the map's own tools; globe-results.js (results kept, followed and watched), visuals.js (runs an app's own code),
                visual-sandbox.js (the worker it runs in), label-places.js (labels that do not overlap),
                dispatch.js and control-operator.js (named actions and controls)
  sonar.js, relief.js, adsb.js + sdr.js + sdr.worker.js (browser SDR)
```

## Layers

`GET /api/v1/layers` lists every layer. `mode` tells data, map tiles and references apart; a reference is an entry that waits for a
key or only points to a provider. A new data layer is a loader in `app/services/feeds/`, registered in `catalog.py`; the sidebar, the
search box, MCP and [`DATA_SOURCES.md`](../DATA_SOURCES.md) (`uv run python scripts/data_sources.py`) then find it by themselves.

| Module | Layers |
|---|---|
| `feeds/datasets.py` | Shared helpers: CSV tables with folded headers (`table`, `column`), time parsing, Maidenhead grid squares. |
| `feeds/aviation_hazards.py` | SIGMETs, G-AIRMETs (AWC), gliders (OGN), pilot reports (opt-in). |
| `feeds/space_events.py` | Fireballs (JPL), meteors (GMN), SatNOGS stations, astronaut photos, solar storms (DONKI), neutrino alerts (IceCube via AMON), magnetic poles (NOAA WMM), ionosphere (opt-in). |
| `feeds/disasters.py` | Copernicus EMS activations, NSW fires, avalanche danger, US Drought Monitor, Japan and New Zealand quakes, NZ volcanoes, smoke plumes (opt-in). |
| `feeds/power.py` | Europe power mix (Fraunhofer ISE's Energy-Charts), wind turbines (USWTDB, local, zoom 8+). |
| `feeds/networks.py` | Radio spots (PSKReporter), Tor relays, BGP route collectors. |
| `feeds/orbits.py`, `feeds/far_spacecraft.py` | Satellites. CelesTrak's CSV form, since its two-line form ends at number 99,999. TESS and James Webb are in no element list: their JPL Horizons tables answer the same calls as an SGP4 satellite (`Track`). `dock()` ties ships to their station. |
| `feeds/seamarks.py` | Buoys and beacons (OpenStreetMap, local, zoom 10+). `earth/seamarks.js` picks the model by shape and colour, never by side: red is port in most of the world, starboard in the Americas and Japan. |
| `services/jet_versions.py` | Which jet of a shared type code (CL60, E545, E550) an address is. The feeds' own names are often wrong here; the serial number decides. |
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

### Buildings, terrain and replay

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

- **Buildings** stand on the drawn ground (`building-ground.js`). Heights come from data before guesses (`estimateHeights` in
  `building-mesh.js`), and the destination's buildings are prepared during a flight. Overture is read first (`pmtiles.py`,
  `overture.py`), OpenFreeMap when it does not answer.
- A city, national or worldwide 3D model that refuses, takes over 30 s or keeps failing tile by tile is replaced by the generated
  buildings (`unavailable` and `standInHere` in `scene.js`), and tried again every two minutes while the camera moves there.
- **3D models.** `fleet.js` (aircraft, ships, transit), `spacecraft.js` (satellites) and `sitemodels.js` (power stations, dams, buoys,
  cameras, chargers, rockets and more) draw them near the camera; `model-card.js` shows the same model in the info card. Files are
  in `static/models/`, in metres, top along +Y, with their credits inside: in `space/`, `satellites/` and `sites/` the nose is along +X, in
  `fleet/` along +Z. `fleet/types.json` says which aircraft types, ship sizes and transit modes each model stands for, and
  `fleet/catalog.json` how large it is. After adding one, run `scripts/model_credits.py`.
- **Traffic.** `vehicles3d.js` draws every simulated vehicle in a few instanced calls: simple shapes (`boxmodels.js`) far off, and
  within 450 m the detailed models (`carmodels.js`), fetched when there is traffic to see.
- `robust.js` sets the budget for the device (tile caches and model counts), retries imagery and terrain, and steps detail down and
  back up with the frame rate.

### Things that move

- **One position for each aircraft.** Reports say when they were true (`_at`), and `air.js` keeps the newest of each aircraft (`hear`). Its
  symbol, a connected app's drawing, the selection mark and flight view all move from that one. What the person flies along with has no
  second mark: `project` in a drawing's code leaves it out until they leave.
- **Things that move** share one frame time (`motion.js`). Near the camera, satellites (`space.js`) and aircraft (`air.js`)
  are placed in every frame, the rest a few times a second; the drawing rate follows how fast the nearest crosses the screen.
  A selected satellite and its line both come from `orbit-path.js` (six-point curve through the server's samples), so the
  line runs through it; a new stretch is fetched before the samples end. From right beside a satellite a true orbit looks like a
  corner (straight to the horizon, straight down from there), so close by the line is drawn for the camera's place, rounded. A new aircraft report is eased in (`easeFrom`),
  and the flown line always ends at the aircraft. After a refresh the ring finds its thing again with `same-thing.js`.
- **The globe draws only on request.** Anything that needs frames to finish (tiles being unpacked, a moving layer) holds a pace in
  `earth.governor` and lets it go when done.
- **Count and average views** are nested round bubbles on a fixed tile grid that split as you zoom.

### Selecting and zooming

- **A click** (`main.js`) selects, lights up the ground and flies there. `sites.js` (no Cesium, tested alone) says for each layer how near
  to go, how large the ring is and which outline to ask for; `highlight.js` draws it. A flight never takes anybody farther away than
  they are. Aircraft and satellites are selected without a flight.
- **Outlines**: `GET /api/v1/outline` (`services/outlines.py`) answers from the bundled borders, OpenStreetMap or Nominatim, kept for 30
  days. "No outline" is an answer, not an error: the ring stays.
- **Heat maps**: one made of things is searched for the thing under the pointer. A density map that comes as pictures asks its source for the
  number: `GET /api/v1/density/{layer}` (`services/density.py`).
- **Zooming on what moves** (`nav.js`, limits in `reach.js`): each step reads the position anew. Within 3,000 km of a selected satellite the
  camera takes hold of it (`space.hold`) and slides it to the middle; beyond 6,000 km it lets go.

### Places and addresses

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

### Data that is kept

- **Data credits** (`services/credits.py`, `GET /api/v1/credits`, `earth/credits.js`): what a layer, transit feed, map library entry, key or 3D
  model says about itself, plus the tables of `DATA_SOURCES.md` and `THIRD_PARTY_NOTICES.md`, which `scripts/data_sources.py` copies to
  `app/data/credits.json`. Cesium writes what is on the map now into `#credits`, inside the same box. `tests/test_credits.py` fails when the
  server reads a host that nobody is credited for.
- **Data Library** (`app/data/map-library.json`, `services/library.py`): one flat entry per map or data set, with its terms and credit. The
  comments at the top of `library.py` say what an entry may hold; `check_entry` turns down a wrong one with the reason. Data is read on the
  server (ArcGIS, GeoJSON, CSV, JSON, GeoParquet), tiles go straight to the browser.
- **Transit feeds** (`app/data/transit-feeds.json`, `services/refresh/transit.py`): built from the Mobility Database. Only feeds whose
  terms are in `transit-licences.json` and that answer now are listed; to add one, read its terms and write them there.
- **Bundled data refresh** (`app/services/refresh/`, status at `GET /api/v1/data/refresh`): cities, airports,
  landmarks, cameras, transit feeds and the map library's provider checks are rebuilt into `.cache/data`.
  **Refresh data**, the pill beside MCP (`refresh.js`, `services/refresh/manual.py`), runs it at once in the same kind of
  child process, after refreshing the layers on the map. A modal box shows each source and holds the page until it is over
  or cancelled. A source read lately (a thirtieth of its interval) is not asked again. **Clean map** is the × in the map controls.
  **Named landmarks** are refreshed weekly by what changed (`named_landmarks` in `refresh/places.py`): the places edited
  since `meta.through`, plus every current id so that deleted ones go. Every 180 days the whole list is read, in bands.

## A connected MCP client

Panopta has no AI of its own. An app reaches the open map through MCP: `connect_globe` with the code from the MCP pill's
prompt, then `control_globe`. The page carries out each tool call (`connect.js`, `map-tools.js`) and says what really
happened. [Connecting through MCP](CONNECT-THROUGH-MCP.md) describes the tools, what stays with the person and how to check it.

**The chat.** What the person types in `ask.js` waits in `talk.py` until the app asks for it: a server cannot call an MCP client,
so the client waits (`next_request`, or `POST /live/listen` for a terminal). One wait at a time counts, the newest. A question the
app took and never answered is handed out once more. The page hears what is new with its long poll (`/live/next`, `heard`). A
reload keeps the connection for 40 seconds: the page writes its key to `sessionStorage` as it goes and takes it out as it comes back.

**Trap: who has hung up.** `request.is_disconnected()` is never true behind the "http" middleware of `main.py`. Long waits use
`while_there` in `controllers/capabilities.py` instead; without it a wait nobody listens to any more swallows a question.

**Jobs.** Anything that needs data or a drawing goes through a job: `open_job`, then the question, plan, queries, design,
drawing, review and answer, each checked before the next opens (`services/jobs.py`, `services/rules.py`). The app's code runs in two closed sandboxes: queries in
`query-sandbox.js` (in a process of its own) and drawings in `visual-sandbox.js`. A command that takes longer
than the wait answers `still_working` with its `request_id`; sending the same `request_id` again waits for the same command,
and it runs once however often it is sent. A map that stops answering in the middle ends the sharing with a readable note.

**Exact requests** ("cameras in Texas", "flights from the USA to India") are one action, `show_on_map`. `POST /live/find`
(`services/finder.py`) runs it on the cached feeds without turning layers on, and keeps the matches for 30 minutes so
"only the Air India ones" narrows the same list. `map-control.js` pins just the matches (`layers.pin`) and hides the other
data layers until the results close: one flight is followed, several are listed.

**Control catalog.** Every button, switch, slider, list and field carries `data-control="<id>"`, its name in `app/views/static/earth/control-catalog.js` (tagged with `control(id, node)` from `controls.js`, or a `"data-control"` attribute). Each entry says what the control does and what using it takes. `tests/js/controls.test.mjs` fails when a control has no name or a name has no entry; the smoke check `every_control_is_named` does the same on screen. `node scripts/controls_report.mjs` writes `docs/CONTROLS.md`.

**The page's dispatcher.** `dispatch.js` is the one way a connected app reaches the page's own functions: an action from the server's list (`GET /live/tools`) with the arguments that list allows, or a control from the catalog through the Operator (`control-operator.js`), which opens the control's panel and leaves files, keys and anything that deletes or costs money to the person. The search box is never given it. Tests: `tests/js/dispatch.test.mjs`, `tests/js/map-tools.test.mjs`, smoke `wrong_requests_are_refused_in_words`, `search_finds_places_and_works_one_switch` and `two_countries_are_one_answer`.

**Traffic on the ground and at junctions.** Road heights come from AWS elevation tiles (sea level), but Cesium World Terrain and Re:Earth draw ellipsoid heights, tens of metres apart (the geoid: about 27 m in Dallas, 60 to 100 m in India), so cars hovered above the streets. Each road tile now learns its own offset from what its vehicles measure under them (`learnDrop` in `traffic.js`, the median of recent drops, ignoring impossible ones from terrain still coarse), and each vehicle follows the drawn ground within 40 m of it. In `traffic-sim.js` movements that do not cross share a junction (a queue following its leader, opposite approaches going straight or turning to their own kerb, the two carriageways of a divided road), an approach that has waited 6 simulated seconds gets its turn, and a vehicle that cannot move for 90 simulated seconds leaves the road, as dedicated traffic simulators do. Downtown Dallas: half the cars stood still before, about 30% after (smoke `traffic_sits_on_the_ground_and_flows`).

### From the words to the answer

```
person's words
  -> open_job   what kind of request is it, in the person's own words          gate 0
  -> question   subject, place, time, what a complete answer shows             gate 1
  -> plan       tasks, each with one agent and one tool                        gate 2
  -> queries    run_query (code) or a finding tool; results get a profile      gate 3
  -> design     which form suits this data                                     gate 4
  -> run_code   drawn, then measured by the map                                gate 5
  -> review     a critic looks at a fresh picture                              gate 6
  -> answer     every number must have a source                                gate 7
```

Lanes: **fast** (control, follow, outside), **short** (find: query, design, draw, answer, without a plan or a review), **full** (show, compare, relate, explain). A change
to an earlier answer (refine) goes back into that job's lane and reuses its data. A drawing gets 3 rounds, a data task 3 tries;
after that the answer must say what is not right.

| Part | Files |
|---|---|
| Records of a job | `app/models/jobs.py` |
| Kinds of request and lanes | `app/services/intents.py` |
| Rules of every gate, the 36 forms | `app/services/rules.py` |
| Job engine, scratchpad, who may use which tool | `app/services/jobs.py` |
| Live connection, its chat and its routes | `app/services/live.py`, `app/services/talk.py`, `app/controllers/capabilities.py` |
| Everyday words to layers, what a complete answer has | `app/services/meanings.py`, `meanings_data.json` |
| Texts the AI app reads (GUIDE, QUERY, CODE, BLOCKS), tool schemas | `app/services/map_tools.py` |
| Specialists' briefs, the critic included | `app/services/specialists.py` |
| MCP tools | `app/mcp_server.py` |
| Query engine | `app/views/static/earth/queries.js`, `query-sandbox.js`, `profile.js` |
| Drawing sandbox and the 36 blocks | `visual-sandbox.js`, `sandbox/*.js` (order in `sandbox/parts.json`) |
| The light on aircraft, ships and public transport, the same at every hour | `modellight.js` |
| Drawings on the globe, measuring, 3D models | `visuals.js`, `visual-check.js`, `visual-models.js`, `above-sea.js` |
| Tools as the page runs them | `map-tools.js`, `live.js`, `connect.js`, `ask.js` |
| Everyday questions and their score | `tests/questions/questions.json`, `readings.json`, `scripts/score.py` (understanding), `scripts/score_live.py` (data, visual, answer on the live map) |
| The 36 blocks on live data | `scripts/live_blocks.py` |

Limits: a query has 20 s of its own time, 200,000 rows read, 25,000 rows in a result, 6 saved results, 3 queries at once. A
job is kept 30 minutes after its last use, 24 jobs a connection, 120 files and 1.5 million characters each.

### What must stay true

- No AI model or voice inside Panopta. The chat box only passes words between the person and the app they connected. No ready-made drawing styles: a block gives shape and motion, the look is the app's.
- The app's code never reaches the network, the page, files or keys.
- "Show" never moves the person's view. Only their own words, or a press on a drawing's button, do.
- An estimate is called an estimate, a source that is down is never a count of zero, and no number is told without a source.
- Every message a gate gives says what to change, in plain words.
- Never commit `.env`, `.mcp.json`, keys, private paths or personal details. Commit and push only when the owner asks.

## The logo

`panopta.svg` stands still; `panopta-loading.svg` curls while something loads (`busy.js`). It has no filter, which browsers draw in
coarse pixels: `scripts/build_loading_logo.py` turns the drawing `scripts/panopta-curl.svg` into one plain outline for each frame.
Run that again after changing the drawing.

## Keys

All optional. [`API_KEYS.md`](../API_KEYS.md) says what each one adds and costs, `.env.example` names every setting, and
`app/services/keys.py` is the list the app shows. The page can test and save a key from this computer only (`key_store.py`);
values are never sent back.

## Checks on GitHub

Workflows live in `.github/workflows/`:

| Workflow | When | What it checks |
|---|---|---|
| `ci.yml` | every push, and pull requests from other people's copies (`contributors.yml`) | **Lint**: Ruff, `uv lock --check`, the workflow files. **Generated files**: every language complete, the control list and the layer tables current. **Python tests** on 3.13 and 3.14, at least 85% of the code run. **Browser modules**: each one parses, unit tests. **MCP connection**: a real client over stdio and HTTP. **Browser checks**: 76 end-to-end checks in headless Chromium against a server without keys, in six parts. **Docker image**: builds, becomes healthy, runs without administrator rights, holds nothing private. |
| `security.yml` | every push, daily | **Library audit**: `uv audit`, `npm audit` for the bundled JavaScript, Grype for the image. What it finds is mailed and fails nothing. **Secret scan**: a committed key fails the run. |
| `codeql.yml` | every push, weekly | Code scanning for Python and JavaScript. |
| `nightly-smoke.yml` | weekly, on demand | All end-to-end checks and one question to every live source. It reports and never fails the build. |
| `release.yml` | tag `v*`, on demand | Runs CI, then publishes `ghcr.io/<owner>/panopta` for amd64 and arm64 and a GitHub release. Example: `git tag v0.2.0 && git push origin v0.2.0`. |

- They run on pushes and pull requests to `main` and `duetedits_feature`. GitHub starts scheduled runs only from the files on
  the default branch: the daily audit and the weekly full suite start once these files are on `main`. They then read
  `SCHEDULED_BRANCH` (set at the top of `security.yml` and `nightly-smoke.yml`).
- `ci.yml` is also a reusable workflow (`workflow_call`): `release.yml` runs it before publishing anything.
- `.github/actions/serve` installs the app, starts it without keys and, when asked, installs Chromium.
- The browser checks of every push are the names in `CORE` in `scripts/smoke.py`, in six parts, each failed one tried twice
  more. One that runs out of time on a page that can no longer give a picture is marked slow (🐢) and only warns; more than two of
  them in a part fail it. Add a check there only when it does not depend on somebody else's service and passes every time without a graphics card.
  The checks named in `LIVE` do read a live service: when one fails it warns (🌐) and does not fail the push.
  A name that no longer exists stops the run. Everything else, the heavy 3D checks included, runs weekly with `--report-only`.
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

## Limits and traps already found

- A mountain of counts must be clear where there is nothing: a floor of the weakest color hides the whole planet. `map.relief` fades it, and
  `visuals.js` splits a mesh into a solid and a soft part, or its far side shows through. `measure` renders the map with and without the
  3D things, so black or unseen shapes are found (`changed`, `darkPart` in `visual-check.js`).
- NOAA's daily raw AIS zips all return 404 now (the index pages are stale); replay works from an AccessAIS
  extract the user downloads and drops in.
- LINZ's own tile service needs a key at most zooms; the public COGs on AWS do not.
- The GloFAS API needs a Copernicus account; its WMS does not.
- Terrascope's WorldCover WMTS resets connections from here; the AWS COGs work.
- `geo.point()` keeps only plain values: set a list or a dict (`_docked`, `_mark`) on `feature.properties` afterwards.
- `space.js` claims any layer whose features carry "Altitude (km)"; use another key for heights.
- Big tables (meteorites, Pleiades, languages, night sky, Argo, ports, meteors) parse in a worker thread
  (`asyncio.to_thread`); parsing them on the event loop stalled every other request for up to 2 s.
- DONKI answers from `ccmc.gsfc.nasa.gov`; `kauai.ccmc.gsfc.nasa.gov` is only the fallback.
- IceCube's AMON notices write dates as YY/MM/DD (`space_events.amon_time`).
- ERDDAP's WMS 1.1.1 wants `srs=EPSG:4326` with a lon/lat bbox: the template token `{bbox-epsg-4326}` makes
  `layers.js` use a geographic tiling scheme.
- `sky.js` is imported by air.js, space.js and weather.js for `LinePrimitive`: never overwrite it.
- Cesium cannot place geometry at the Earth's centre: never show an entity before its position is set.
- `Feature.geometry` (app/models/layers.py) is a dict, not an object.
- WebKit reports a JSON parse of an HTML/text error page as "The string did not match the expected
  pattern": always use `getJSON`.
- Two separately ground-clamped markers settle at different moments and drift apart while zooming: draw
  the selection ring in the icon's own billboard collection (main.js `ringAt`).
- Layers with more than 1500 points are not clamped to terrain for speed; `layers.js liftNearView` lifts
  the visible ones when the camera is low.
- Nominatim needs `accept-language=en`, at most one request a second, and caching (done in /regions).
- The STAC datetime must be RFC3339 (`…T00:00:00Z/..`).
- The intro flight overrides `camera.setView` for about 5 s after load: wait or `cancelFlight()` in tests.
- A module named like a route function shadows it (`recent_imagery` was imported `as latest`).
