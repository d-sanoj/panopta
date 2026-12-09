# Open data we could add next

Sources that Panopta does not use yet. Status was checked on 2026-12-08 by calling each endpoint.

- ✅ keyless: answered with real data and no key
- 🔑 free key: answered "key missing", or the provider documents a free key
- 💰 paid
- ⚠️ caveat: read the note before building
- ✔ built on 2026-12-08 (keyed ones switch on when their key is in `.env`)

Built on the second pass: trains in Spain, Norway, Malaysia and Queensland; Texas, Catalonia, Iceland and New Zealand cameras; Washington State ferries; Autobahn warnings; German river levels; Germany and Ireland weather warnings; worldwide rain radar (RainViewer); Wikipedia and Commons nearby; power plants (WRI); Kp in the aurora note; UNHCR figures on the country card; adsb.fi as an aircraft backup; and a daily TomTom tile budget.

Also built: a traffic simulation on every road (TomTom speeds when `TOMTOM_API_KEY` is set) and World Bank facts on the country card. Left as catalog references because the format could not be checked or there is no area search: UK National Highways, APRS.fi, Global Fishing Watch, Movebank, ENTSO-E, Electricity Maps. Not built: HPWREN (HTML only), OpenTrafficCamMap (untested), Netherlands NDW (large DATEX II file), Caltrans PeMS (account), HERE, Waze, Japan JMA (no coordinates), EURDEP and openSenseMap (no readings), PeeringDB (datacenters layer already exists), WHO GHO and people in space (Open Notify's crew list is out of date).

Everything already in Panopta is left out, including aircraft, satellites, AIS (Baltic and Norway), trains, transit, the live CCTV feeds, alerts, balloons, outages and air sensors.

## 1. Live video you can play in the browser

| Source | What it gives | Access | Checked | Notes |
|---|---|---|---|---|
| ✔ **iptv-org** (`iptv-org.github.io/api`), now all categories except film and series | 32,069 TV channels; 2,184 news streams in 159 countries, each tagged with a country | ✅ | 19 of 24 random news streams played in a browser (CORS open) | Covers BBC News, Al Jazeera English, France 24, CGTN, TV9 and many more. ⚠️ It is a community list of publicly reachable streams. Rights stay with each broadcaster, and some links are geo-blocked or go offline. Place each channel at its country (or its city when known). |
| ✔ **YouTube Data API v3** `search.list` with `eventType=live&location=…&locationRadius≤1000km` | Live streams near any point: city cams, ports, airports, news, nature cams | 🔑 free Google key | Docs still list these parameters | Each search costs 100 of the 10,000 daily quota units, so cache results by area. Plays in YouTube's embedded player. |
| ✔ **NASA live** (ISS exterior and crew, NASA TV) | Live video from space | ✅ (YouTube embed) | In the reference app | Attach to the ISS card. |
| ✔ **NPS webcams** (`developer.nps.gov/api/v1/webcams`) | 287 US national park cameras; some stream live (YouTube), others are stills | 🔑 free key (`DEMO_KEY` works for testing) | ✅ with `DEMO_KEY` | |
| ✔ **Windy Webcams API v3** | Tens of thousands of webcams worldwide; stills and timelapse, plus `player.live` when the owner streams | 🔑 free key | "Missing header x-windy-api-key" | ⚠️ Free tier: image links expire after 10 minutes and attribution is required. Live streams often open on the owner's site. |
| ✔ **Radio Browser** (`api.radio-browser.info`) | About 22,000 geolocated live radio stations with HTTPS streams | ✅ | ✅ (mirrors are sometimes down) | Built as the Live radio layer. |
| **Airport and runway cams** (Flightradar24/CamStreamer 24/7 streams on YouTube) | Live runway video, the closest thing to "cockpit" views | YouTube embed (find with the YouTube API) | Search only | |

### Live cockpit video
No airline or tracking service publishes live flight-deck video. Tail and nose camera views exist only on some airlines' in-flight entertainment systems. Realistic options:
1. **Rendered cockpit:** ride a tracked aircraft with our 3D terrain, using its live position, heading and altitude (this is what the reference app does).
2. **Runway and airport live cams** (YouTube) next to the selected airport.
3. **YouTube live search** for "cockpit" or "flight deck" while a pilot streamer happens to be live (rare, unpredictable).
4. **ISS live video**, the one real live "cockpit" stream.

## 2. More cameras (stills, refreshed every few minutes)

| Source | What | Access | Checked |
|---|---|---|---|
| ✔ **ALERTCalifornia** (`cameras.alertcalifornia.org/public-camera-data/all_cameras-v3.json`) | 1,310 wildfire cameras with position, heading and field of view | ✅ | ✅ |
| ✔ **USGS volcano ash cams** (`volcview.wr.usgs.gov/ashcam-api/webcamApi/webcams`) | 467 volcano cameras with bearing | ✅ | ✅ |
| **HPWREN** (`hpwren.ucsd.edu/cameras`) | San Diego–area mountain-top fire cameras | ✅ (HTML index) | ✅ |
| **OpenTrafficCamMap** (GitHub) | Community list of US DOT camera URLs | ✅ | Not tested |
| **Wisconsin, Georgia, Louisiana, Ontario 511** | Live video | 🔑 | Already wired (needs keys) |

## 3. Traffic: live speeds and "traffic everywhere"

No open source shows live GPS positions of everyone's cars or phones; that data is private and sold only in aggregate. The realistic approach for every street:
- Draw moving dots on every OpenStreetMap road (our map already has these roads).
- Set their speed and density from live flow data where we have it, and from road type plus time of day (using the new day/night clock) everywhere else.

| Source | What | Access | Checked |
|---|---|---|---|
| ✔ **TomTom Traffic Flow and Incidents** | Live speed and congestion on roads worldwide, from aggregated GPS | 🔑 free tier | `TOMTOM_API_KEY` already supported. ⚠️ TomTom's pages differ on the free quota (50,000 tile requests a day versus 200,000 raster tiles a month); confirm on its pricing page. |
| **HERE Traffic** | Same kind of worldwide flow data | 🔑 freemium | Free quota not confirmed |
| ✔ **Finland Digitraffic TMS** (`tie.digitraffic.fi/api/tms/v1/stations/data`) | About 500 road sensors: speed and counts, every minute | ✅ | ✅ |
| **Netherlands NDW** (`opendata.ndw.nu/trafficspeed.xml.gz`) | Speeds from thousands of road loops, every minute | ✅ | ✅ (gzip DATEX II) |
| ✔ **TfL road disruptions** (`api.tfl.gov.uk/Road/all/Disruption`) | London roadworks and incidents with geometry | ✅ | ✅ |
| **UK National Highways** | England's motorway closures and incidents | 🔑 free subscription key | "Invalid Subscription Key" |
| **Caltrans PeMS** | California freeway speeds (about 40,000 detectors) | 🔑 free account | Not tested |
| **Waze for Cities** | Jams and incidents | ⚠️ partner program for governments | |

## 4. Live GPS-type positions

| Source | What moves | Access | Checked |
|---|---|---|---|
| ✔ **GBFS shared scooters and bikes** (MobilityData `systems.csv`, about 1,000 systems) | Live position of every free-floating scooter and bike; Lime Paris alone returned 1.8 MB | ✅ for most systems | ✅ |
| **APRS.fi** | Ham-radio GPS trackers: cars, balloons, boats, hikers worldwide | 🔑 free key; free apps only; credit and link required | "no apikey" |
| **Movebank** | GPS-tagged animals (birds, whales, wolves) in public studies, some live | ✅ public studies / 🔑 account for some | ✅ study lookup |
| ✔ **OSM public GPS traces** (`api.openstreetmap.org/api/0.6/trackpoints`) | Millions of uploaded GPS points: where people actually travel (historical) | ✅ | ✅ |
| **Global Fishing Watch** | Fishing-vessel activity and vessel search | 🔑 free key | "invalid token" |

## 5. Alerts and environment (more countries)

| Source | What | Access | Checked |
|---|---|---|---|
| ✔ **Meteoalarm** (`feeds.meteoalarm.org`) | Official weather warnings for about 38 European countries | ✅ | ✅ |
| ✔ **Environment Canada** | Weather alerts (Atom) | ✅ | ✅ |
| **Japan Meteorological Agency** (`jma.go.jp/bosai/warning/data/...`) | Japanese weather warnings | ✅ | ✅ |
| ✔ **UK Environment Agency** (`environment.data.gov.uk/flood-monitoring`) | Live flood warnings and river levels | ✅ | ✅ |
| ✔ **NOAA Tides & Currents** | 303 live water-level stations | ✅ | ✅ |
| ✔ **EMSC** (seismicportal.eu) | Earthquakes worldwide, faster in Europe | ✅ | ✅ |
| **EURDEP** (`remap.jrc.ec.europa.eu`) | About 5,000 official European radiation stations | ✅ | ✅ (station list) |
| **openSenseMap** | Citizen weather and air boxes | ✅ | ✅ |
| ✔ **PurpleAir** | About 30,000 air sensors | 🔑 free key | "ApiKeyMissingError" |
| ✔ **eBird** | Live bird sightings worldwide | 🔑 free key | 403 without a key |
| **Blitzortung** | Live lightning strikes | ⚠️ no open API; non-commercial terms | |

## 6. Power, internet and infrastructure

| Source | What | Access | Checked |
|---|---|---|---|
| ✔ **UK Carbon Intensity** (`api.carbonintensity.org.uk/regional`) | Live grid mix by UK region | ✅ | ✅ |
| ✔ **ERCOT** (Texas) | Live demand and capacity | ✅ | ✅ |
| ✔ **US EIA** | Hourly demand and generation for every US balancing area | 🔑 free key (`DEMO_KEY` works) | ✅ |
| **ENTSO-E** | Live generation and load for every European country | 🔑 free key | 401 without a key |
| **Electricity Maps** | Carbon intensity worldwide | 🔑 free tier (limited zones) / 💰 | Not tested |
| **PeeringDB** | Internet exchanges and data centers worldwide | ✅ | ✅ |
| ✔ **RIPE Atlas** | 15,708 connected internet probes (live status) | ✅ | ✅ |
| ✔ **OpenCelliD** | Cell-tower locations | 🔑 free key | "API Key not known" |
| ✔ **Open Charge Map** | EV chargers worldwide | 🔑 free key | "must specify an API key" |
| ✔ **France fuel prices** (data.economie.gouv.fr) | Live price at every French fuel station | ✅ | ✅ |

## 7. Country facts and society

| Source | What | Access | Checked |
|---|---|---|---|
| ✔ **World Bank API** | Thousands of indicators per country (population, GDP, energy, health) | ✅ | ✅ |
| ✔ **OurAirports** | 80,000 airports, runways and frequencies | ✅ | ✅ (12 MB CSV) |
| ✔ **UK Police** (`data.police.uk`) | Street-level crimes by month, England and Wales | ✅ | ✅ |
| ✔ **ReliefWeb** | Disasters, situation reports and news per country | ✅ (needs `appname`; v1 retired, use v2) | v1 gone, v2 not tested |
| **WHO GHO** | Health indicators per country | ✅ | Not tested |
| **People in space** (`api.open-notify.org/astros.json`) | Who is on the ISS and Tiangong now | ✅ | ✅ |

## Not usable
- **Taiwan freeway cameras:** servers timed out.
- **511NY:** moved to a new platform; camera API not confirmed.
- **Madrid traffic feed:** access denied.
- **Skyline Webcams, EarthCam:** no public API.
- **Live airline cockpit video:** does not exist publicly.
