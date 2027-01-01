# Open work

Each task says what is missing. Rules: [`AGENTS.md`](../AGENTS.md). How things work: [`ARCHITECTURE.md`](ARCHITECTURE.md).
Prove a finished task with a check in `scripts/smoke.py` and look at its picture. Remove it here when it is done.

## Connected apps

- [ ] Panopta's own first guess of the layer is right for 78% of the wordings kept aside for testing; the goal is 90%. Do not tune it with
      `held_out` questions: the next step is new ones, written by somebody else (`scripts/score.py my-readings.json`).
- [ ] The answer to connecting is long (30 KB, mostly the tools' schemas), too much for some terminals to show at once.
- [ ] A main thread that is busy all the time keeps a drawing's heartbeat alive, so an endless loop in it may not be stopped. Rare.
- [ ] When the query process runs out of memory, a query running beside the guilty one fails too. It is told to run again.
- [ ] Owner's decision: an interactive globe panel inside MCP clients.

## Known faults

- [ ] Pictures of US national parks do not load: their addresses arrive with the host written twice.
- [ ] Natural Resources Canada has taken its fire service offline for security. The active fires use Esri Canada's copy meanwhile, which rests from
      November to March: look whether the national service is back.
- [ ] `flight_replay` needs worldwide positions at most six minutes apart, so it fails when the day's free OpenSky requests are nearly used up.

## Globe

- [ ] More verified landmark models, open city models in more regions, and a look at dense cities on slow computers.
- [ ] Sea floor in 3D uses Terrarium's bathymetry (about 1.8 km). GEBCO's 15-second grid as terrain would need an encoder on the server,
      like `elevation.py`.
- [ ] Lidar for more countries with open 1 m data (Netherlands AHN, Denmark, England): add them to `elevation.COVERAGE` and
      `LIDAR_AREAS` in `terrain.js` together.
- [ ] Shade the relief tiles of the Data Library in a worker: they cost about 10 frames a second while moving.
- [ ] Orbital sensor footprints that stay, and a launch replay.

## Data

- [ ] Drawing styles for the remaining Data Library entries; check legends, coverage and dates of each.
- [ ] Transit: filters by kind, route shapes, playback, broader rail.
- [ ] Cameras: grouping, alignment presets, projection that follows the terrain. Check Houston, Tark Tee and Google Street View with
      authorised access.
- [ ] Check the pilot report, GloTEC and smoke plume sources live, then turn them on by default if they answer.
- [ ] Watch the date format of IceCube's notices (YY/MM/DD); if it changes, `amon_time` drops the alerts.
- [ ] HackRF One in the browser receiver (only RTL-SDR works), and a try with a real dongle.

Open sources that answered without a key and are not used yet: HPWREN fire cameras, OpenTrafficCamMap, warnings of the Japan
Meteorological Agency, EURDEP radiation stations, openSenseMap, PeeringDB, WHO health indicators, people in space. With a free
account: Movebank, ENTSO-E, HERE traffic, Caltrans PeMS, National Highways, APRS.fi, Electricity Maps.
