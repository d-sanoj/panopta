# Handoff: broken 3D buildings, and the last assistant checks

Written 2026-12-19 for whoever picks this up next. Read `AGENTS.md` first (the owner's rules), then
`docs/HANDOFF.md` (architecture) and `docs/ASSISTANT-WORKSPACE.md` (the assistant).

## State of the repository

- Branch `duetedits_feature`, last commit `e7354af`. Ignore `main`.
- **The whole assistant rebuild is uncommitted**: 54 changed, 13 deleted and 21 untracked files. Do not reset,
  stash, clean or switch branches. The owner asks for commits and pushes; do not make them unasked.
- `.mcp.json` is untracked and holds a private path. Never commit it.
- `.env` holds the owner's keys (including `CESIUM_ION_TOKEN` and a Gemini key). Never print, log or commit them.
- No code has been changed yet for the buildings problem. Everything about it below is diagnosis.

Run it (one server only on port 4173; check whether it is already running first):

```sh
env -u GEMINI_API_KEY uv run --env-file .env fastapi dev --port 4173
```

## Task 1 (most important): the 3D buildings look broken

> **Update 2026-12-20: sinking and jumping while zooming are fixed.** `building-ground.js` reads the terrain that is
> drawn, and each building's height goes to the graphics card, so the mesh is not rebuilt. Where the finest ground and
> the drawn ground differ, buildings stand on the higher one; their walls reach 8 m below it. The check is
> `buildings_keep_to_the_ground_while_zooming` in `scripts/smoke.py`.
>
> **Later the same day:** footprints come from Overture first (OpenFreeMap after 6 s or on failure), the street map's
> 5 m filler is no longer read as a height, and unmeasured buildings take the Open Buildings satellite height, then
> the median of like-sized measured neighbours, then a guess (`estimateHeights` in `building-mesh.js`; checked by
> `building_heights_come_from_data`). Every generated building is one matte charcoal (the owner's choice); the designed
> landmark models keep their own colours. A clash of two functions named `follow` in `designed-landmarks.js` had
> stopped every landmark model loading; the ground one is now `keepToGround`. Tiles no longer wait for close terrain
> before building (they follow the drawn ground afterwards). When a flight starts, `scene.js` raises
> `earth.flightPlanned` and `buildings.js` prepares the destination's tiles and landmark models on the way
> (`prepare`), so they are on screen when the camera lands.
>
> Layout (owner's request): coordinates (with a comma) and height/heading are two pills bottom left; the top right is
> the clock pill, a round "i" button for data credits, and full screen; the Shortcuts button is gone ("?" still opens
> the list); on wide screens the assistant is a two-line bar across the top between the search box and the clock, and
> the search box narrows while it is open. Later: the search box was folded into the assistant (one bar, the logo in
> its own round pill; a click on a compact answer clears the bar for typing; "Details" opens under the same row with a
> follow-up box), the glass is clear and neutral (`--glass`, `--frost`), the layers list and the dock's panes sit in
> the bottom of the left side, details of a selection in the bottom of the right, and the dock and the map controls
> share one thin row (`.bottom-row`, made in `workspace-dock.js`) with the coordinates first and the map credit last.
> The pill rows sit 12 px from the top and 16 px from the bottom, every pill 8 px from the next. Panopta is desktop
> only: the phone layout, its media queries, the phone layer sheet and the phone steps of the browser checks were
> removed, and the page asks phones for a 1280 px wide view. Device budgets (memory, touch) still lower detail.
> Logo: `earth/panopta.svg` (still: favicon, corner) and `earth/panopta-loading.svg` (curling: splash). `busy.js`
> swaps the corner mark to the curling one while a reason is open: a layer's first load, an assistant turn, or the
> military context fetch (shown after 150 ms, so instant answers never flicker).
>
> The diagnosis below describes the code before this, and the note above about uncommitted assistant work is also old.

### What the owner sees

At 25.9257 N, 80.2336 W (Miami Gardens, Northwest 20th Avenue and 172nd Street), camera at 69 m, heading 329,
dark street map, 3D and Labels on, traffic simulation on:

- Most buildings are thin slabs, almost flat on the ground. Many look far too low.
- Some are only torn, jagged pieces of a roof.
- The picture stutters.
- When zooming in, many buildings disappear and only one or two stay.

The owner wants the best rendering possible: right heights, whole buildings, no flicker, no vanishing, and a view
whose buildings appear together.

### How it works now

| File | What it does |
|---|---|
| `app/views/static/earth/buildings.js` | Picks the z14 tiles, loads them, uploads and shows the meshes, matches them to the ground |
| `app/views/static/earth/building-worker.js` | Builds a tile's mesh off the main thread |
| `app/views/static/earth/building-mesh.js` | Footprints, heights, roofs, walls, ground under a building |
| `app/views/static/earth/scene.js` | Terrain choice (`setupTerrain`), Cesium OSM Buildings, national models |
| `app/views/static/earth/ui.js` | `enableDefaultBuildings`, the building switches |
| `app/services/buildings.py`, `overture.py`, `building_heights.py` | Overture footprints, satellite height estimates |

With `CESIUM_ION_TOKEN` set, which the owner has, the ground is **Cesium World Terrain**. Without it, it is the
keyless Terrarium terrain. The two take different paths through `buildings.js`.

### What the code shows

1. **The ground under buildings is rough when the Cesium key is set.** `groundGrid` uses the 49 x 49 grid only for a
   terrain with `heightsAt` (the keyless one). For Cesium terrain in street mode it calls `sampleTerrain` at level 12
   on a 9 x 9 grid for a tile about 2 km wide, and waits at most 1.8 s.
2. **Its fallbacks can be badly wrong.** After that wait it uses `globe.getHeight`, which may still be reading a huge
   coarse tile, and a missing height becomes 0. Cesium heights are above the ellipsoid, so the ground in Miami is
   well below 0.
3. **The correction is weak on that path.** `checkGround` compares only 5 x 5 points, skips differences up to 1.5 m,
   and skips every tile whose `detail` is not 0. Its timer is also cleared on each terrain loading event.
   `drawnGround`, which is precise, runs only for a terrain with `heightsAt`.
4. **Unmapped heights become 5 m.** In `buildingParts`, street mode uses `mapped ?? 5`. It skips `guessHeight`, floor
   counts and the satellite estimates (`readHeights` is not called in street mode either).

### Likely causes (not proven yet)

- **Slabs and torn roofs:** the drawn terrain is above the ground the mesh was built on, so it covers the walls and
  cuts through the roofs. Points 1 to 3 would cause this.
- **Too low even when whole:** point 4. Check how many OpenFreeMap buildings here have no real height.
- **Vanishing on zoom:** finer terrain loads close up and rises over the buildings. Other suspects: `held` tiles,
  `drop` and `KEEP`, `clearance()` reading a wrong ground height, and camera near/far clipping.
- **Stutter:** repeated `repaint` as the terrain refines, the swap of meshes, or z-fighting.

Related evidence: seven browser checks fail with the Cesium key set and pass without it:
`selection_ring_stays_on_symbol`, `overture_buildings`, `cctv_gizmo`, `close_satellite_imagery_with_slow_lidar`,
`lidar_terrain`, `street_mountain_and_landmark_render`, `measurement_averages_and_vehicle_counts`. Also, a view link
into Hyderabad started 192 m under the ground. This points to a wider problem with Cesium terrain.

### Suggested order

1. Reproduce it. Turn buildings on (`window.earth.buildings.setEnabled(true)`), because a fresh test page may have
   them off. My only run had them off, so its measurements prove nothing about buildings.
2. For each tile, compare `entry.ground` with `viewer.scene.globe.getHeight` at many points as the terrain settles,
   and print the spread of footprint heights. Set the camera by an absolute height only after the terrain has
   loaded: `getHeight` first returned values hundreds of metres wrong.
3. Repeat with the Cesium key emptied on another port to separate terrain causes from the rest.
4. Fix the ground: a dense, reliable grid for Cesium terrain, no trust in coarse tiles, no silent 0, and a precise
   correction at every detail level. Consider walls that reach a little below the ground, so that a small mismatch
   hides no building. Roofs must still keep their right height above it.
5. Fix the heights: real heights first, then floor counts, then measured estimates, then a guess by type and size.
   Overture may have heights that OpenFreeMap lacks; check its coverage here. Keep "(estimated)" in the card.
6. Never remove a good mesh until its replacement is on the graphics card, and measure frame times while zooming.

### Done when

- Screenshots at 1,200, 300 and 69 m show whole buildings with believable heights in Miami Gardens, a downtown with
  towers, hilly San Francisco, and Hyderabad (17.4440, 78.4493).
- This holds with and without the Cesium key, and on dark, light and satellite maps.
- Zooming from 1,200 m to 69 m and back loses no building and does not flicker.
- `scripts/smoke.py` has a check for it, and frame times are no worse than `docs/PERFORMANCE.md` records.

## Task 2: the assistant says there is no traffic simulation

With Local AI chosen, the owner asked for a traffic simulation in Hyderabad. It answered twice that there is no such
layer, and offered `road-traffic`. The second time the owner had said they could see it.

The simulation is not a layer. It is the action `traffic_simulation` (`assistant.js`, near line 997) and the controls
`traffic.on`, `traffic.speed` and `traffic.density` (`control-catalog.js`). It runs where the camera is, near the ground.

- `find_capability` in `agent-tools.js` recently gained `other_kinds_that_fit`, so a search among layers also names
  matching switches. Not confirmed: whether the owner's page already had that change. Reload and try again.
- `look_at_map` should say the simulation is on when it is. Check `state()` in `agent-tools.js`, so that "I can see
  it" is not contradicted.
- Check the full request: go to Hyderabad, come low enough, start the traffic.
- Do not solve it with phrase tables or keyword routing. The owner does not want rules for the assistant.

## Task 3: finish checking the assistant

The last complete results, before the latest fixes:

| AI | Questions it was never tuned for |
|---|---|
| Gemini (`gemini-3.1-flash-lite`) | 14 of 15 |
| Local (`qwen3:4b-instruct`) | 19 of 30 (15 questions, twice) |

Unit tests passed after those fixes: 2,661 Python and 249 JavaScript. The retest with real models was stopped early.

1. Run the two question sets again. The full set has never been completed.

   ```sh
   uv run --with playwright==1.58.0 python scripts/assistant_eval.py --held-out --repeats 1 --provider gemini
   uv run --with playwright==1.58.0 python scripts/assistant_eval.py --repeats 1
   ```

   The Gemini key is on the free tier, 15 requests a minute. Editing a `.py` file reloads the server and puts the
   local AI to sleep, so do not edit while a test runs.
2. Known local failures: "the two lowest planes over Texas", "the weakest quake in Japan this week", and "go back to
   what I had". Say plainly what it cannot do; do not weaken a test.
3. Run `scripts/smoke.py` again and look at the `assistant-*.jpg` pictures in `scripts/out/`.
4. Realtime voice was tested only with a stand-in, never with a real provider.
5. Five older browser checks also fail: `local_map_first_frame`, `concise_feature_and_flight_details`, `street_view`,
   `zoom_floor`, `landmarks_positron_globe`.

## Data refresh (done)

Bundled snapshots that go stale are refreshed on the owner's machine, keyless, by `app/services/refresh/`:
cities, airports, named landmarks, the designed-landmark catalog, OpenStreetMap data centres and dams, the Oregon and
Japan camera list, Tallinn cameras, transit feeds (Mobility Database catalog) and a weekly check of the map library's
providers. Refreshed files go to `.cache/data`; `app/services/datastore.py` makes every reader prefer them, and cached
readers notice a new file without a restart. The server starts `python -m app.services.refresh --due` in a nice'd child
process two minutes after startup and then hourly (a dev reload stops it; finished datasets are kept). Each builder
checks its answer (well-known rows present, no big shrink) and keeps the current copy on failure, retrying in 6 h.
`--list`, `--reset`, `--bundle NAME` (write into app/data to commit). Status: `GET /api/v1/data/refresh`.
Tallinn's camera host does not answer from this machine, so that list stays as shipped.

## Map sources: rail, runways, bus, airspace, pipelines, cables, borders (done, uncommitted)

- Loaders: `app/services/feeds/ways.py` (OpenStreetMap through Overpass, OurAirports, FAA, BTS, openAIP, Transitland,
  geoBoundaries) and `app/services/feeds/gtfs_routes.py` (bus routes from GTFS zips found in the Mobility Database
  catalog, prepared once and kept 7 days in `GTFS_CACHE_DIR`).
- Bundled: `app/data/places/airfields.json.gz` (refresh dataset `airfields`). Built locally: the shipping-density COG
  (refresh dataset `shipping-density`, 535 MB download, written to `.cache/data/maps/`).
- Drawing: features carry `_draw` hints and go to `ways.js` (pure geometry in `waygeom.js`). Cesium centres a
  `PolylineVolumeGeometry` cross-section across its line and stands it on the line, so rails are offset lines
  (`parallel`), not offset shapes.
- Small-box layers set `follow` (degrees) in the catalog so they refetch before the view leaves their data.
- openAIP and Transitland need keys and were not exercised live.

## What the owner has decided

- The assistant is AI only: no phrase tables, no keyword routing. Describe a way of working instead.
- It may change anything on the map, and the view moves only when the person asks.
- Code the AI writes runs only in the sealed worker (`code-runner.js`), never for voice or connected apps.
- No silent switch from the local AI to a cloud one.
- Every feature works without a key. Buildings and terrain must look right both ways.
- All layers are off at the start.
- The project is non-commercial and open source, so CC BY-NC data is fine.
- New visual designs need the owner's approval. They dislike half-finished work and want plain, short answers.

## Checks before saying it is done

```sh
uv run python -c "import app.main"
for f in app/views/static/earth/*.js; do node --check "$f"; done
node --import ./tests/js/setup.mjs --test 'tests/js/*.test.mjs'
uv run pytest -q
uv run --with playwright==1.58.0 python scripts/smoke.py
```

Look at the screenshots yourself. Do not report a visual fix from numbers alone.
