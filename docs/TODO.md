# Panopta work queue

**Current work: the job process for connected AI apps. Its plan and open steps are in [AGENTIC_PLAN.md](AGENTIC_PLAN.md).**

Ordered by value to the owner. Each task says what "done" means; prove it with a check in
`scripts/smoke.py` and screenshots. Keep `[ ]` / `[x]` and the notes current as you go, so whoever picks
this up next (Claude or Codex) knows exactly where things stand. Rules: `AGENTS.md`. Context:
`docs/HANDOFF.md`.

## Connected apps: what the December 25 stress test left open

- [ ] Run the whole job process with a real AI app connected over MCP, on a computer that reaches the live sources (flights,
      air quality, clouds, CelesTrak). It was played by hand over the live connection, with fixed and made-up data.
- [ ] Measure frames a second of the blocks with 25,000 rows on a real graphics card. In software WebGL the measurement timed out.
- [ ] See each block over light imagery and tilted, with real data, and drag the timeline, swipe, front and the panel of below.
- [ ] A main thread that is busy all the time keeps a drawing's heartbeat alive (late ticks are forgiven), so an endless loop in
      such a drawing may not be stopped. Rare; look again if it is seen.
- [ ] When the query process runs out of memory, a query running beside the guilty one fails too. It is told to run again.
- [ ] Smoke checks that fail for reasons other than blocked hosts (see the plan, step 5): `reference_markers_and_standard_map`,
      `fleet_models`, `boxes_hold_what_is_in_them`, `new_sidebar_and_styles`, and `boot_sequence` on a slow graphics card.
      Run the 27 building, camera and imagery checks on a machine that reaches their sources.
- [ ] The review gate does not ask that an answer says where a drawing is when it lies outside the person's view.

## Parity brief (December 2026)

Tiers 1, 2 and 3 are done (see HANDOFF "Parity"). Tier 3:

- [x] 9 Languages: 15 locales
- [x] 10 World clock
- [x] 11 Stories player (removed December 22)
- [x] 12 Satellite swath
- [x] 13 Classified satellites (SeeSat-L elements)
- [x] 14 ISS telemetry (opt-in)
- [x] 15 Military awareness
- [x] 16 Drone airspace
- [x] 17 Sea marks and ski runs (verify)
- [x] 18 First-run missions (removed December 22)
- [x] 19 Keyless command bar
- [x] 20 Radio tuner
- [x] 21 CCTV calibration gizmo
- [x] 23 Realtime voice (removed December 22 with the built-in assistant)
- [x] 24 Analyst queries
- [x] 25 Data Library expansion
- [x] 26 Scene data packs (own data only; removed December 22 with the Director)
- [x] 27 Cyber Sonar HUD
- [x] 28 GhostMaps (CC BY-NC-SA, attributed)
- [x] 29 Performance instrumentation and docs/PERFORMANCE.md
- [x] Key-gated: Street View (no spend), WebUSB SDR, LiveUAMap
- [x] Boot sequence (stages and failures; the look stays the owner's splash)

Follow-ups this tier surfaced:
- [ ] Shade relief tiles in a worker: they cost about 10 FPS while moving (PERFORMANCE.md).
- [ ] HackRF One in the browser SDR (only RTL-SDR is supported).
- [ ] Try the SDR with a real dongle, and Liveuamap and Street View with real keys, when the owner has them.
- [ ] Owner's design pass over the placeholder panels (SDR, Street View consent, sonar).

## Open data round (December 13)

- [x] 33 data layers, 4 tile layers and the heights renderer (see HANDOFF)
- [x] 3D trees and animated water removed
- [x] Layer stacking, redraw and icon lifting fixes

Follow-ups:
- [ ] Run `scripts/perf.py` in a browser on this branch and on `main` and compare frame times. It was not run
      for this round because it needs Playwright and a browser installed.
- [ ] Check the pilot report, GloTEC and smoke plume endpoints live, then turn them on by default if they answer.
- [ ] Watch IceCube's AMON date format (YY/MM/DD); if it changes, `amon_time` drops the alerts.
- [ ] Owner's design pass over the new layers' colours and the turbine and meteor drawing in `heights.js`.
- [ ] Revisit the "Checked and not built" list if a licence or a stable address changes.

## Open data sources (December 11)

- [x] PLATEAU, 3DBAG and swissBUILDINGS3D, loading by themselves inside their countries
- [x] Open Buildings 2.5D heights for buildings OSM has no height for
- [x] 1 m lidar terrain: USGS 3DEP and LINZ
- [x] DGT road cameras; NDW live speeds in the traffic simulation
- [x] AccessAIS ship replay from a dropped file; NOAA transit counts
- [x] GEBCO colour and sea floor in 3D; GloFAS floods; WorldPop and WorldCover
- [x] CI: `.github/workflows/ci.yml` (lint, tests, smoke against a live server, Docker image)

Follow-ups:
- [ ] Sea floor in 3D uses Terrarium's bathymetry (ETOPO1, about 1.8 km). GEBCO's own 15" grid as terrain
      would need a server-side Terrarium encoder over its COGs, like `elevation.py`.
- [ ] Lidar for more countries with open 1 m COGs (Netherlands AHN, Denmark, England): add them to
      `elevation.COVERAGE` and `terrain.js LIDAR_AREAS` together.
- [ ] Owner's design pass over the ship replay bar (placeholder look).

## 0. Housekeeping

- [x] Commit the uncommitted work listed in HANDOFF "State at handoff" (committed and pushed to
      `duetedits_feature` by December 22).
- [ ] Re-audit `FEATURES.md` against the 3D globe (its rows predate removing the 2D page); mark what is
      really in the globe now.

## 1. Offline landmark search

Famous places must resolve with no web request, so connected apps and the search bar never depend on
Photon or Nominatim being up.
- [x] Build a bundled gazetteer of notable landmarks, campuses, airports, stadiums, parks, monuments,
      bridges, universities, from Wikidata (CC0) via its SPARQL endpoint or the QLever mirror: label, English
      aliases, coordinates, type, country, and a notability score (sitelink count). A script in `scripts/`
      regenerates it; the output ships in `app/data/places/`.
- [x] `services/places.local_places` searches it (accent- and case-folded, aliases, prefix matches), ranked by
      notability and closeness to a `near` point; answers before any remote geocoder.
- [x] Parse Open Location Codes (plus codes) and MGRS/WGS84 UTM grid references. Short plus codes use
      a named locality or the map center.
- Verified: Apple Park, Googleplex, Taj Mahal, Golden Gate Bridge, Burj Khalifa, Wembley Stadium,
  Charminar, DFW and JFK all resolve with geocoder calls blocked. Pack: 150,633 places, 5.3 MB; the build
  drops settlements by type name (but keeps anything with a landmark type such as "urban park"), and the
  search drops Wikidata copies of a bundled city or airport, so "Paris" frames the city and "DFW" lists once.
  `scripts/build_landmarks.py` retries QLever 429s; rerun it if the pack needs refreshing. The `landmark_search` smoke check
  also covers the search box and the fly-to action.

## 2. Keyless 3D buildings where OSM is thin (India, Africa, South America)

- [x] Preserve Overture building parts, mapped heights and roof metadata, and courtyard openings.
      Use a smaller wire format, cancel offscreen requests and coalesce geometry into one primitive per tile.
- [x] Add a local building archive option and stream the Taj Mahal and Statue of Liberty from Landmarks.
- [ ] Broaden the catalog of verified landmark assets, integrate open city models in more regions, and profile
      dense-city scenes on physical low-end devices.

OSM has few buildings in many Indian cities, so the keyless 3D city looks flat there.
- [x] Add footprints from Overture Maps buildings (which merge OSM, Microsoft and Google Open Buildings,
      with heights where known) as a second keyless source in `buildings.js`, used where OSM is empty.
      Find a keyless tiled form (Overture's PMTiles releases, or a server-side reader of its GeoParquet on
      AWS Open Data cut into z14 tiles and cached). Heights: Overture height, else floors × 3 m, else a
      modest default by footprint area.
- Done when: Hyderabad (17.4440, 78.4493) at 700 m shows extruded buildings over most built-up blocks.
- Done: `app/services/pmtiles.py` reads Overture's public PMTiles over HTTP ranges; `overture.py` finds the
  latest release from the STAC catalog daily and keeps z14 tiles on disk 30 days (a stale copy is served
  while the host is down). `GET /buildings/overture/14/{x}/{y}`. The browser tries Overture first and falls
  back to OpenFreeMap for 60 s after a failure. Ground heights come from `scene.sampleGround`
  (sampleTerrainMostDetailed throws on the keyless terrain, which had left buildings under the ground).

## 3. Photoreal 3D (key exists in code; owner action)

- [x] Add keyless textured municipal 3D meshes for Hong Kong, Helsinki and Lyon in the same scene as
      cameras and other layers. Hong Kong passed the integrated browser check.
- [x] Bound Google tileset memory and preload destinations. Reuse a concurrent Google tileset load.
- [ ] Owner: create a free Cesium ion account, put the token in `.env` as `CESIUM_ION_TOKEN`.
- [ ] Then verify Photoreal in "Globe & 3D" at Hyderabad and Apple Park, and that the action
      `toggle_photoreal` turns it on. Add bounded retries for failed tiles.

## 4. Annotations drawn on the globe

- [x] Poll the shared pin board while the app is visible. Draw selectable, labeled Cesium pins and
      reflect deletions.
- [x] Render shared drawings through the same annotation interface and add push updates. Lines and
      areas (`kind`, `points`), single delete, and `GET /annotations/stream` (server-sent events; the
      browser polls only while the stream is down). MCP tools `add_drawing` and `remove_annotation`.
      Streams end on SIGINT/SIGTERM so `fastapi dev` reloads do not wait on open pages.

## 5. Share links and scenes

- [x] Top bar Share action uses scene links (`scenes.js` since the Director was removed on December 22).
      Restore camera, layers, city mesh, optics and imagery dates.
- [x] Extend the scene codec to restore feature selection and layer filters. Searches are saved as specs
      (`layers.setFilter(id, keep, spec)`) and re-run by `control.restoreFilter`; the selection is matched
      by ICAO/NORAD/MMSI/id/title, then by nearest same-titled feature.
- [x] Stories with ordered scenes, captions, timed playback, local save, JSON import/export and links to
      individual chapters (removed December 22).

## 6. Map library

- [x] Search and filter the map library's catalog entries, with attribution, terms and coverage, and enable them
      by default through imagery and feature adapters (96 and 54 at first; 94 entries, 93 shown by default, since
      December 22). Verify GSI imagery, EPA, NOAA and Smithsonian data.
- [ ] Add specialized renderers for the remaining eligible datasets and terrain packs. Verify per-source
      legends, regional coverage, date options, and eligibility before promoting entries.

## 7. Realtime voice

Removed on December 22 with the rest of the built-in assistant. MCP clients connect instead
([how](CONNECT-THROUGH-MCP.md)).

## 8. Cockpit mode

- [x] Cockpit attitude and instruments, vessel bridge, persistent satellite ride and nadir view.
- [x] Cockpit moving map (track up, range rings, trail, route to destination, traffic with relative
      altitude) and weather briefing (`GET /flight/briefing`: Open-Meteo winds aloft at the flight's
      pressure level with head/crosswind, nearest and destination METARs).
- [ ] Persistent orbital sensor footprints, launch replay, fully integrated ISS telemetry and media scenes.

## 9. Vehicle model fleet

- [x] Procedural glTF models by type (narrow-body, wide-body, regional jet, turboprop, helicopter, light
      aircraft, military; cargo ship, tanker, container ship, ferry, sailboat), chosen from the feed's type
      fields, built in `models.js` (no downloaded assets unless licence-clean).

## 10. Languages

- [x] Move every interface string to `app/views/static/earth/i18n/en.json`, add a locale picker, and ship at
      least es, fr, de, hi, ja, zh-CN, ar (right-to-left).
      `scripts/extract_strings.py` rebuilds the catalogue and reports coverage;
      `scripts/translate_strings.py` fills gaps with Gemini and caches them in `i18n/<locale>.json`.
      All 14 locales were complete on December 22 (1,257 strings each).

## 11. Rendering robustness

- [x] Memory budgets for tilesets by `navigator.deviceMemory`, retry of failed imagery/terrain tiles with
      back-off on 429, a frame-rate monitor that lowers detail (`robust.js`).
- [ ] Horizon culling for large point layers.

## 12. Tests

- [ ] Browser checks that fail on this branch and also failed before December 18, 2026, not looked into yet:
      `concise_feature_and_flight_details`, `street_view`,
      `local_map_first_frame`, `zoom_floor`, `landmarks_positron_globe`. `flight_replay` needs worldwide positions at most
      six minutes apart, so it fails when the day's free OpenSky requests are nearly used up. `drone_airspace` needs the
      FAA's grid service.

- [x] `pytest` for the backend: every data layer and upstream-backed route under seven failure modes
      (timeout, refused connection, 429, HTML 502, HTML 200, empty body, empty JSON), plus unit tests for
      places, PMTiles, key saving, annotations, the briefing and the ephemeris. `uv run pytest` (about
      15 s; no test can reach the network).
- [x] Browser checks in `scripts/smoke.py` for each feature above; run both before every commit.

## 13. Packaging and keys

- [x] An in-app "Power up" panel that writes keys to `.env` (local machine only, never over the network to
      other hosts), with a test button per key. `PUT /keys/{name}` and `POST /keys/{name}/test` accept only
      loopback clients with a localhost Host and Origin; values are never echoed. Restart to apply.
- [ ] A packaged desktop build (optional).

## 14. Live data and globe tools

- [x] Project camera stills and live video on the globe, with heading, pitch, range and independent
      coverage. Add King County cameras and optional Google Street View in the map's camera panel.
- [x] Add Houston with a permission gate and Tark Tee with registered API-key support.
- [x] Add Entur, MiWay and Adelaide Metro for 60 registered vehicle-position feeds. Record a trail
      from incoming fixes for the selected vehicle.
- [x] Render global NOAA GFS and ECMWF IFS wind, pressure and temperature. Add view context,
      camera and satellite-pass workflows, camera telemetry and feature brackets.
- [ ] Add camera grouping, alignment presets, terrain-aware reprojection, and additional worldwide
      camera packs. Verify configured Houston, Tark Tee and Google Street View with authorized access.
- [ ] Expand transit coverage and add per-mode filters, route shapes, historical playback and broader rail.
- [ ] Expand regional tracking, weather timelines, air quality, satellite imagery and open-data overlays.
- [ ] Extend SDR controls and rendering presets.
- [ ] Owner's decision: an interactive globe panel inside MCP clients (a new visual design), and more workflows.

## Done (for reference)

- [x] Photon + Nominatim in parallel; JSON errors only.
- [x] Sun, Moon and planets at true positions (Astronomy Engine).
- [x] Selection ring stays on its icon; 2D/3D toggle; camera coverage outlines in 2D and 3D.
- [x] Scoped searches with a results box; recent satellite imagery (Sentinel-2, HLS, VIIRS).

## Done: sharp ground and light buildings (2026-12-09)

- The frame monitor no longer coarsens globe terrain or imagery. It sheds photoreal/city-mesh detail,
  the 3D building ring and at most 10% of pixels, and restores them after a few seconds of rest.
- Esri's sharp imagery now starts at terrain level 12 (was 14), so chase and flying views at 3–9 km stay crisp.
- 3D buildings: one merged mesh per tile with baked shading (no shadows, no per-building pick ids), a 3×3
  tile ring (5×5 only looking down from low), 16 tiles kept, 2 builds at a time, hidden while following an
  aircraft above 2 km. With 65,000 buildings on screen, frames cost about 0.5 ms more than with none.
  Clicks find the building by footprint.
- Fixed: tiles queued but not yet started were lost when the camera moved and stayed "loading" forever.
  Fetches, terrain sampling and the whole tile build are now bounded in time.

## Done: faster base globe and removable place pins (2026-12-10)

- Draw bundled Natural Earth imagery for the first globe frame while satellite tiles and terrain load.
  Bound fly-to look-ahead to the destination and let visible tiles refine after the camera stops.
- Draw pin labels as browser text. Remove one with its close button or all with Clear all pins.

- Street mode draws a bundled Natural Earth outline while visible street tiles load. Both street styles use
  OpenFreeMap vectors without point symbols and keep the same detail threshold through camera movement.
  Rapid zooms skip more intermediate terrain levels, and adjacent
  high-resolution terrain fallbacks share one decoded parent tile.
- Shade the street maps from elevation tiles (`street-relief.js`, worker and `slopeShade` in `relief.js`) instead of
  from mesh triangles, so relief is smooth at every zoom. Source tiles stop at z13: finer ones cost about eight times
  the downloads and looked the same, because most of the data is 30 m. Terrain heights keep their fractions.
- Paint street tiles in a pool of workers from the vector data (`street-map-worker.js`, style in `positron.js`) in
  place of one hidden MapLibre map, whose queue held tiles for up to 3.5 s. One source tile serves every level below
  z14. Split the tiles' merged features first: one held 16,000 building outlines and took 0.5 s to draw.
- Street views swap in whole (`loadingDescendantLimit`), with slimmer roads and dark colours for every road at night.
- Flight view draws designed landmarks out to 60 km by apparent size, and 3D buildings under the normal height
  limits. The plan runs on a clock there, because a followed aircraft never lets the camera rest.
