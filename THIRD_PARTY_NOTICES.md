# Third-party notices

## Local landmark meshes (CC0)

- [Taj Mahal by Mint](https://mint.gg/free-3d-models/taj-mahal). Panopta uses two simplified and compressed
  versions of this reconstruction. Placement is aligned to the mapped mausoleum and minarets.
- [Statue of Liberty on its pedestal by Innerscene](https://www.innerscene.com/tools/library/3d-parts/statue-of-liberty-on-its-pedestal-c8a7318f).
  Panopta uses two simplified and compressed versions of this reconstruction.

The source authors publish both models under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
The local GLBs use meshoptimizer geometry compression and KTX2 textures. OpenStreetMap and Overture
retain their attribution for the surrounding buildings and footprints.

## God's Eye View fleet models (MIT)

`app/views/static/models/fleet/` holds the procedural fleet models and their type tables
(`catalog.json`, `types.json`) from God's Eye View, https://github.com/bilawalsidhu/gods-eye-view,
under the MIT license (copy in `app/views/static/models/fleet/LICENSE-gods-eye-view.txt`). The model
resolvers in `app/views/static/earth/fleetset.js` are adapted from its `src/data/fleetModels.js`.

## God's Eye View smart layers policy (MIT)

`app/views/static/earth/smart.js` adapts the band ladder, per-band roles, priorities, budget and retry
rules from God's Eye View's `src/smartLayers/policy.js` and `src/data/viewBands.js`, mapped onto
Panopta's own layer ids and coverage boxes.

## God's Eye View detection policy (MIT)

The bracket budgets per height and density stop, per-layer weights, elastic sharing and keyhole fade in
`app/views/static/earth/tactical.js` are adapted from God's Eye View's `src/data/detectionPolicy.js`; the
frame-rate readout follows its `src/ui/frameRateMonitor.js`.

## God's Eye View geo import and spotlight (MIT)

`app/views/static/earth/geoimport.js` adapts the import limits, format sniffing, zip reader and GPX
reading from God's Eye View's `src/data/geoFileImport.js`. `app/views/static/earth/spotlight.js` follows
the spotlight idea and colours of its `src/data/spotlight.js`, in a much smaller form.

## God's Eye View keyboard shortcuts (MIT)

`app/views/static/earth/shortcuts.js` follows the key set and the typing and chord rules of God's Eye
View's `src/ui/applicationShortcuts.js`. The help panel and its look are Panopta's own.

## God's Eye View world clock (MIT)

`app/views/static/earth/clock.js` follows the one-clock model (live, seek, play at a rate, go live) of
God's Eye View's `src/time/worldClock.js`. The timeline bar and the server-side SGP4 positions at another
time (`orbits.positions_at`) are Panopta's own.

## God's Eye View stories (MIT)

`app/views/static/earth/storyplayer.js` follows the idea of GEV's `src/stories` (a story browser with a
pin per story, a scrub-able player, restoring the person's globe on close). The six stories, their
captions, the player and its look are Panopta's own; GEV's shipped story and its data pack are not used.

## God's Eye View satellite swath and imaging sensor pack

`app/views/static/earth/swath.js` adapts the swath geometry of God's Eye View's `src/cockpitSwath.js`
(MIT). `app/data/imaging-sensors.json` is adapted from GEV's imaging sensor pack
(`src/data/local_data/imaging_sensors/`, compiled by hand on 2026-11-04 and extended 2026-12-07): 62
platforms' specification facts (swath widths, resolution, pointing and radar geometry), each cited in
its `sources` field to the operator's or agency's pages. Panopta keeps only the fields it draws from.

## Classified satellites (amateur element sets)

The `sat-classified` layer follows God's Eye View's `server/providers/space/amateurSatellites.js` (MIT):
it merges Mike McCants' `classfd` and `inttles` element-set files (kept from SeeSat-L amateur visual
observations, https://www.mmccants.org/), keeps the newest set per object from the last 30 days, asks that
hobbyist server at most every 12 hours and backs off two hours after a failure. Credit shown in the layer:
"Amateur Optical Tracking (SeeSat-L)".

## ISS telemetry relay

`app/services/feeds/iss_telemetry.py` follows God's Eye View's `server/providers/space/issTelemetry.js`
(MIT): the ISSLive adapter set and client id, the joint items, TLCP update decoding, the feed's time
stamps, the signal rule and the retry ladder. Panopta speaks TLCP over HTTP streaming instead of a
WebSocket and adds four cabin readings. The data is NASA's public ISSLive feed; it publishes no terms of
use, so the relay is off unless the operator sets `ISS_TELEMETRY_ENABLED=1`.

## Military context

`app/services/awareness.py` and `app/views/static/earth/awareness.js` follow the idea of God's Eye View's
awareness layer and `src/data/militaryAwarenessEngine.js` (MIT): a fixed 250 km radius around the subject,
one cohort per source, and a source that cannot answer reported as unknown rather than zero. The code,
the sources and the panel are Panopta's own.

## First-run missions

`app/views/static/earth/firstrun.js` follows the show policy of God's Eye View's
`src/firstRunExperience.js` (MIT): never on a share link, `?welcome=0/1`, a session flag for every close and
a durable flag only for "Don't show this again", and storage failures that fail open. The missions, copy
and panel are Panopta's own.

## Keyless command bar

`app/views/static/earth/commands.js` follows the approach of God's Eye View's `src/ui/omnibarIntent.js` (MIT):
split a typed line into clauses, read each as a camera move, style, layers, follow target or place, and run
the camera first so layers load for the new view. The vocabulary, actions and code are Panopta's own.

## Radio tuner

`app/views/static/earth/radiotuner.js` takes the dial model (a virtual tape of station ticks around a continuous
coordinate, snapping to the nearest station on release) and the idea of quiet synthesized static while tuning from
God's Eye View's `src/ui/radioTunerModel.js` and `src/layers/radio/tuningNoise.js` (MIT). Code and look are Panopta's.

## CCTV calibration gizmo

`app/views/static/earth/cctvgizmo.js` adapts the drag math of God's Eye View's `src/data/cctvGizmo.js` (MIT):
ray-to-axis closest point, ray-to-plane intersection with a grazing-angle guard, and ring angles, and follows its
handle set (heading and pitch rings, east/north/up arrows, range and field-of-view handles). Drawing, wiring and
look are Panopta's own.

## Pinokio launcher

`pinokio/` and `scripts/pinokio.py` follow the design of God's Eye View's `pinokio/` scripts and
`scripts/pinokio-*.mjs` (MIT): the menu states, an app-scoped ENVIRONMENT template copied on install, and refusing
to start while Pinokio's tunnel sharing is on. Panopta's helper is its own Python, built around uv and FastAPI.

## Analyst queries

`app/views/static/earth/analyst.js` follows the design of God's Eye View's `src/data/analystEngine.js` (MIT): a pure
engine over data already loaded in the browser (no fetches), scope kinds (view, region, radius, anywhere), field
checks that answer which fields exist, and follow-up memory over the last result. The field model, derived fields
and code are Panopta's own.

## Data Library relief and GeoParquet

`app/views/static/earth/relief.js` adapts God's Eye View's `src/library/relief.js` (MIT), and the GeoParquet
partition index in `app/services/library.py` follows its `src/library/parquet.js` (MIT). Uses pyarrow (Apache-2.0).

## Scene data packs

`app/services/packs.py` and `app/views/static/earth/packs.js` follow the design of God's Eye View's Director
data packs (`src/director/packs/`, `docs/DIRECTOR-DATA-PACKS.md`, MIT): manifest version 1, attribution with a
licence, size and SHA-256 checks, per-shot pack selection and the same limits. The code is Panopta's own, and
the bundled `noto-2024` pack is built from the USGS earthquake catalogue (U.S. public domain). GEV's Nepal flood
pack (non-commercial) is not used.

## Cyber Sonar

`app/views/static/earth/sonar.js` follows the timing and sector maths of God's Eye View's `src/cyberSonar.js`
(MIT; GEV credits its scanner idea to kk376's tactical sonar visual style). The drawing code is Panopta's own,
and its look is a placeholder.

## GhostMaps (S2 Underground)

The `ghostmaps-*` layers show map products from S2 Underground's public GhostMaps repository
(https://github.com/s2underground/GhostMaps): "S2 Underground © 2025 by S2A1 is licensed under CC BY-NC-SA 4.0"
(https://creativecommons.org/licenses/by-nc-sa/4.0/). **Non-commercial use only**, with attribution; shares must
keep the same licence. Panopta does not redistribute the files: each server fetches them from the repository at
a pinned commit. The watcher design (git ref advertisement, commit-pinned raw URLs, blob-sha disk cache) follows
God's Eye View's `server/providers/ghostMaps.js` and `src/layers/ghostMaps/catalog.js` (MIT).

## Browser SDR

`app/views/static/vendor/webrtlsdr/` is the RTL2832U WebUSB driver from @jtarrio/webrtlsdr 3.0.7
(https://github.com/jtarrio/webrtlsdr), Copyright 2024 Jacobo Tarrio Barreiro, Apache License 2.0 (copy in that
folder's `LICENSE`). Only its `dist/rtlsdr` driver files are included, unchanged except that the source-map
comments were removed. `app/views/static/earth/adsb.js`, `sdr.js` and `sdr.worker.js` follow the structure of
God's Eye View's `src/sdr/` (MIT): ADS-B decoding (CRC-24, CPR positions, plausibility checks) in a worker
fed by the dongle. The self-test messages are the worked examples from Junzi Sun's "The 1090 MHz Riddle".

## Liveuamap

The `conflicts-live` layer reads Liveuamap's API only when the server owner sets `LIVEUAMAP_API_KEY`
(a paid, metered key) and shows Liveuamap's items with links back to them. The request format follows
God's Eye View's `server/providers/news/upstream.js` (MIT).

## God's Eye View aircraft enrichment (MIT)

The aircraft card and type lookups follow God's Eye View's data handling (MIT): the Planespotters.net photo
checks in `app/views/static/earth/planespotters.js` (only Planespotters' image host and photo pages, the
photographer credited beside the photo, after `src/data/planespottersPhoto.js`); OpenSky's extended emitter
categories and adsbdb type lookups for untyped aircraft near the camera in `app/services/aircraft_types.py`
and `air.js` (after `src/sources/live/aircraft.js`, `src/data/aircraftClass.js` and
`src/layers/flights/enrichment.js`); and the idea of one small, reused Cesium scene for the card's turning
model in `modelview.js` (after `src/render/cesium/cardPreviews.js`). Each Planespotters photo is © its
photographer. Place names over the imagery are Esri's World Boundaries and Places reference tiles, the source
God's Eye View uses for its card maps (Esri, HERE, Garmin, © OpenStreetMap contributors and the GIS user
community).

## Open data added December 11

No code was copied for these; each source keeps its own terms, credited in the app where it is drawn.

- PLATEAU 3D city models, Ministry of Land, Infrastructure, Transport and Tourism (Japan): PLATEAU terms
  (CC BY 4.0 compatible). Panopta merges the published LOD2 and LOD1 composite tilesets into one tileset.
- 3DBAG by the 3D geoinformation group, TU Delft: CC BY 4.0.
- swissBUILDINGS3D, Federal Office of Topography swisstopo: open government data, attribution required.
- Google Open Buildings 2.5D Temporal: CC BY 4.0. Heights are machine-learning estimates from satellite imagery.
- USGS 3D Elevation Program: public domain. LINZ New Zealand elevation: CC BY 4.0.
- DGT (Dirección General de Tráfico) National Access Point: Spanish public sector reuse terms.
- NDW (Nationale Databank Wegverkeersgegevens): open data, attribution to NDW.
- NOAA Office for Coastal Management, AccessAIS and AIS transit counts: public domain.
- GEBCO Compilation Group, GEBCO Grid: public domain. Copernicus Emergency Management Service, GloFAS:
  Copernicus terms, attribution required.
- WorldPop (University of Southampton): CC BY 4.0. ESA WorldCover 2021: CC BY 4.0.
