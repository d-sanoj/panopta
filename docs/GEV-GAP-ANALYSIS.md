# Panopta vs God's Eye View: what differs, why, and what it takes

Checked on 2026-12-10 against the owner's running keyless GEV (`~/gods-eye-view`, commit 95366272e, no
`.env`, so the same no-key conditions as Panopta) and the code in both projects. Every claim marked
**verified** was measured or seen in a screenshot this session; the rest is read from code or docs and
says so. Side-by-side images: `scripts/out/gev-compare/` (git-ignored).

## 0. Two things to know first

- **`localhost:4173` is two apps right now.** GEV's Vite server (`npm run dev`, started 14:23) listens on
  `[::1]:4173`; Panopta listens on `127.0.0.1:4173`. A browser that prefers IPv6 opens GEV at
  `http://localhost:4173`. Use `http://127.0.0.1:4173` for Panopta (the smoke suite now defaults to it).
- **Size.** GEV `src` is 1.22 M lines, of which 661 k are tests; ~560 k lines of app code (~96 k of them
  comments), 163 k lines of bundled JSON data, 78 k lines of server. Panopta: ~28 k lines of app code
  (12.2 k Python, 16.1 k JS, 4 k CSS) and ~3 k of tests. GEV is ~18x the code and ~200x the tests.
  Panopta has more layers (269 vs GEV's 36 layer modules); the gap is depth per layer, not breadth.

## 1. Why GEV looks so much clearer without Google — verified

GEV's keyless map is the same Esri World Imagery Panopta uses, with Re:Earth terrain. It loads **no
building layer at all** (its network log for a city view: only `services.arcgisonline.com`,
`terrain.reearth.land` and its own server). Two things make it look sharp and "3D":

1. **Esri down to level 23** (`ESRI_MAX_LEVEL = 23` in `src/maps/globeEngine.js`). Esri's Vantor (Maxar)
   metro imagery reaches roughly 7.5-30 cm a pixel in many cities. Panopta capped Esri at level 19 and
   stretched 60 cm pixels up to 16x close up. **Fixed:** Panopta now asks for level 23 too; Miami at
   75 m shows the same parked cars and rooftop AC units as the owner's GEV screenshot
   (`3-fixed-detail-and-orbit-ring.jpg`).
2. **The "buildings" are the photo.** Looking straight down at Willis Tower from 500 m, GEV shows its full
   side wall (`2-gev-buildings-are-the-photo.jpg`): impossible from geometry, so it is the off-nadir
   satellite photo. Tilt the camera and the leaning buildings in the photo read as 3D. Re:Earth's terrain
   is bare earth (147 m on Willis Tower, 151 m on the street beside it; verified), so no rooftops come
   from terrain either.

Panopta draws its OSM/Overture extrusions (flat-coloured blocks) over that same photo by default, which
hides the effect. See section 3.

## 2. Grey patches while zooming — verified

There were two different things:

| What | Where it came from | GEV | Status |
|---|---|---|---|
| Patchwork that flashes for a moment at ~20 km | Panopta's blend: Esri started at level 12, so a tile still loading showed the Sentinel-2 mosaic, whose colours differ (Lake Michigan navy vs Esri teal), and before the earlier fix the bare globe | n/a (one layer) | **Fixed**: Esri now runs at every level (a loading tile shows its own blurrier parent), with Sentinel-2 on top only up to level 11 |
| Rectangles that stay (dark-blue blocks, a hazy grey block over the lake) | Esri's own mosaic: each tile region comes from a different satellite photo and date | **Identical** in GEV (`1-esri-patches-same-in-both.jpg`) | Data, not code. Options below |

Options for the persistent seams (owner's call): national/state orthophotos where they exist (Panopta's
library already lists NAIP, US statewide imagery, swisstopo SWISSIMAGE, IGN France, PNOA Spain, Bayern
DOP40, NRW DOP…) used automatically as the near layer inside their coverage; these are single-campaign
mosaics with far fewer seams. Not built or measured yet.

## 3. Realistic buildings without Google

What exists, honestly:

| Route | Realism | Coverage | Cost / key | Notes |
|---|---|---|---|---|
| **Photo only, no blocks** (what GEV does keyless) | High from above and at moderate tilt; flat when you get low and side-on | Everywhere Esri is sharp | None | Panopta: switch the colour blocks off by default over satellite imagery; keep them as an option and for heights/clicks |
| **Procedural facades** (windows from `building:levels`, roof shapes from `roof:shape`, materials/colours from OSM tags, PBR lighting; the Streets GL / OSM2World approach) | Game-like, convincing at street level, never photographic | Wherever OSM/Overture has footprints | None | The real build if we want buildings at street level. Weeks of work: roof geometry, facade shader, LOD, shadows |
| **Open photogrammetry / textured city models** (Panopta already loads city meshes such as Hong Kong; Japan PLATEAU publishes textured LOD2 3D Tiles for many cities; several European cities publish meshes) | Photographic | City by city | None (open licences, check each) | Add sources city by city into `city_meshes` |
| Cesium ion free token → Google 3D via ion (GEV's "free key" tier) | Photographic | Global | Free account, non-commercial terms | It is Google data; listed only because GEV offers it |

Recommendation: (1) now, colour blocks off by default under satellite imagery (instant GEV parity in
look); (2) then procedural facades as a proper feature; (3) add open city meshes as they are found.

## 4. Satellite orbit rings: who is right — verified

Both drawings are "correct" for different questions:

- **The orbit in space** is (nearly) a closed ellipse. Propagate one period with SGP4 and convert every
  point to Earth-fixed coordinates with the Earth's rotation **frozen** at one moment: the line closes.
  That is GEV's ring (`src/layers/satellites/orbits.js`: "Fix GMST to reference time so the orbital ring
  closes"). It only drifts by the slow J2 precession (the ISS ring misses by ~8-11 km after a full orbit).
- **The path over the ground** never closes: the Earth turns ~24° under a low orbit each revolution.
  Panopta used to draw that ground track and also lift it to one constant height (wrong for elliptical
  orbits). That is why its "orbit" never met itself.

**Fixed:** the server returns `ring` (one period centred on now, real heights, 361 points) and
`ring_epoch`; the browser turns the ring with the Earth each frame so the satellite stays on it; the
dashed ground track stays as the path over the ground. ISS ring closes to 11 km at 414-439 km height;
a Molniya orbit keeps heights from <2,000 km to >30,000 km (tests in `tests/test_orbit_ring.py`, smoke
`orbit_ring`). Still missing vs GEV: direction chevrons along the ring, the altitude/speed sparklines in
the panel, and an option to draw rings for a whole class (e.g. every GPS satellite) at once.

## 5. Aircraft history and moving trails

What GEV does (read from code):
- A **trail only for the aircraft you track**: backfilled from OpenSky `/tracks/all` (4 credits a call,
  60 s cache, cooldown on 429) and then grown from live fixes, up to 2,000 points, re-read every 60 s,
  fading cyan polyline (`src/layers/flights/policy.js`, `server/providers/aircraft/tracks.js`).
- A **world clock** architecture (`src/time/snapshotTimeline.js`) that can replay any layer whose source
  answers "snapshot at time t". In keyless mode the aircraft source declares **no** timeline ("ADSB.lol
  does not expose a supported live-history endpoint"), so live flights do not replay keylessly.
- The famous reconstructions (Iran 4D, the Learjet crash) are produced videos and stories, not a live
  feature of the open app.

Panopta today: the followed aircraft gets a trail and a curtain from `/aircraft/{hex}/track` plus live
fixes; no replay of all aircraft.

What it would take to do what the owner describes (aircraft streaming out of an airport or base over a
timeline): Panopta's server already polls worldwide (OpenSky, ~20 min anonymously) and regional (adsb.lol,
30 s). Recording the regional snapshots to disk (a rolling 24-48 h around chosen places) gives a real
history; the browser then plays it on the existing world clock with fading trails for every aircraft,
filtered by origin airport/base (routes come from the VRS standing data already loaded). This goes beyond
GEV's keyless app. Honest limit: worldwide history without a key is only as dense as OpenSky's anonymous
budget (one snapshot per ~20 min); dense history is regional. The GIFs from earlier in the session are
not in my current context: send them again and the replay will be matched to them frame by frame.

## 6. Recent imagery — verified working

Same sources as GEV: Sentinel-2 L2A 10 m (Earth Search STAC, cloud-optimised GeoTIFFs), NASA HLS
S30/L30 30 m, VIIRS 250 m. Chicago returns 23 passes including a full-coverage Sentinel-2B scene from
5 Dec. Panopta renders Sentinel-2 tiles on the server; GEV reads the COGs in a browser worker.

Gap is the workflow, not the data (GEV ~7,000 lines vs Panopta 251): a day strip ranked by cloud and
coverage, START HERE (clearest recent day), preview thumbnails per day, before/after comparison,
export, and the drape appearing instantly from the worker. To be built to match the GIFs.

## 7. Weather: clouds that move — read from code

Both use NOAA nowCOAST. The difference is processing:

| | GEV | Panopta |
|---|---|---|
| Frames | Whole-world 4096x2048 images per time step, plus a detail window around the view | Latest tile mosaic only (hourly refresh) |
| Look | **Cloud key**: clear sky made transparent from the infrared brightness (`infraredAlpha.js`), "Clouds only" or "Full image" | Whole infrared image at 58 % opacity: a grey wash |
| Placement | Drawn on a **shell above the globe** that rises with the camera (`shellPlacement.js`, `shellRendering.js`) | Draped flat on the ground |
| Time | On the world timeline: drag back, Play, Live; next frame warmed before it is shown | Radar loops 3 h; clouds do not animate |

Panopta's wind (particles), radar timeline and lightning exist; the missing piece is exactly the cloud
pipeline above: fetch nowCOAST frames by time, key out clear sky, draw on a raised shell, play on the
world clock. The temperature field stays as an option, not the headline.

## 8. Layer-by-layer map (GEV README list vs Panopta)

Present in both (depth not yet audited one by one unless noted): live flights, military flights,
GNSS integrity, fire perimeters, vessels, satellites (classes), earthquakes, news/conflicts (GDELT,
Liveuamap with key), air quality, simulated traffic (TomTom optional), CCTV (GEV projects camera views
into 3D), ALPR, street level (KartaView, Panoramax, Google; GEV also Mapillary), radio, transit, rail,
bikeshare, routing/directions, active fires (FIRMS), launches, installations, restricted airspace,
wildlife, wind, rain radar, lightning, clouds, cyclones, datacenters, dams, submarine cables.

Known depth gaps (from this and earlier sessions): clouds (section 7), flight history (section 5), recent
imagery workflow (section 6), CCTV projected into 3D, Mapillary, cockpit WX cloud effect, orbit
chevrons/sparklines, stories/director polish, and test depth (GEV's 661 k test lines).

## 9. Proposed order

1. Colour blocks off by default over satellite imagery (look parity, small).
2. Clouds pipeline: cloud key + raised shell + timeline (high visual impact).
3. Flight history recorder + replay with trails, filter by airport/base.
4. Recent imagery workflow (day strip, START HERE, compare).
5. Procedural building facades.
6. Per-layer audit of the remaining shared layers against GEV, one layer at a time, with a smoke check
   and a GEV side-by-side screenshot for each.

## 10. Status (2026-12-10)

| # | Item | State | Where |
|---|------|-------|-------|
| 1 | Colour blocks off by default | Done: "3D buildings everywhere" is opt-in | `buildings.js`, `ui.js` |
| 2 | Moving clouds, whole planet, every 10 min, on the timeline | Done: NOAA + NASA GIBS + EUMETSAT IR mosaic, 12 km shell, frame blend | `feeds/clouds.py`, `clouds.js` |
| 3 | Flight history + replay with trails, airport/base filter | Done: 48 h SQLite recorder of every live fix, "Record traffic here" watches, replay on the world clock with fading trails, "Only through here" | `flight_history.py`, `history.js` |
| 4 | Recent imagery workflow | Done: 30-day clarity strip, "Start here", clearest-earlier "Before" pick, one-click swipe compare, Newest/Clearest sort | `recent_imagery.py`, `timemachine.js` |
| 5 | Procedural building facades | Done: windows, floors, shopfronts, roofs, lit at night, by building type | `buildings.js` |
| — | Orbit chevrons + class rings | Done: direction chevrons on the ring; "All <class> orbits" | `orbits.py`, `space.js` |
| 6 | Per-layer audit | Not started | — |

Limits worth knowing: flight history only exists for what this server has seen (OpenSky's worldwide snapshot
every few minutes, adsb.lol every 30 s near viewed or watched places), so replays far from anywhere watched
are sparse. Clouds are infrared, so cold clear ground in high-latitude winter can read as thin haze.
