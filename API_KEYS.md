# API keys

**Panopta needs no key.** Aircraft, ships, satellites, weather, earthquakes, fires, cameras, 3D buildings, search and MCP all work without
an account. A key only adds a layer, sharpens one, or raises a limit.

<p align="center"><img src="assets/api-keys/keys-panel.webp" alt="The API keys panel in Panopta, with one card for each key" width="820"></p>

## Add a key

1. In the app, open **Tools → API keys**. Each key has a link to the page where you get it.
2. Paste it, press **Test**, then **Save**. It is written to `.env` on your computer.
3. Restart the server.

Or copy `.env.example` to `.env` and fill in the lines you want. Keys stay on the server, except those marked 🌐, which
the browser has to see: restrict them to your own address and to the one service on the provider's page.

## Which ones are worth it

| If you want | Get | Cost |
|---|---|---|
| Real, photographed 3D cities | `CESIUM_ION_TOKEN` | Free for personal use |
| Aircraft everywhere, renewed every 90 seconds instead of every 20 minutes | `OPENSKY_CLIENT_ID` and `OPENSKY_CLIENT_SECRET` | Free |
| Live road traffic | `TOMTOM_API_KEY` | Free up to a daily amount |
| Many more webcams | `WINDY_API_KEY` | Free |

## Every key

**Free**: no card, no bill. **Generous**: the free amount is far more than one person uses. **Metered**: free up to an amount, then it costs money.
**Paid**: no free plan that helps here. Limits were read on the providers' pages on December 27, 2026, and can change; “not published”
means we found no number there.

### 3D and imagery

| Key | What it adds | Cost | Free limit |
|---|---|---|---|
| [`CESIUM_ION_TOKEN`](https://ion.cesium.com/signup) 🌐 | Photorealistic 3D cities, Cesium World Terrain, Cesium OSM Buildings | **Free** for one person's own, non-commercial use | [15 GB of streaming and 1,000 photorealistic 3D sessions a month](https://cesium.com/platform/cesium-ion/pricing/) |
| [`GOOGLE_MAPS_API_KEY`](https://console.cloud.google.com/google/maps-apis/) 🌐, unless `GOOGLE_3DTILES_DIRECT=0` | The same 3D cities straight from Google, nearest Street View, Google place search | **Metered**, needs a billing account | [1,000 3D sessions a month](https://developers.google.com/maps/billing-and-pricing/pricing). Panopta stops at 900 (`GOOGLE_3DTILES_MONTHLY_ROOTS`) |
| [`GOOGLE_MAPS_BROWSER_KEY`](https://console.cloud.google.com/google/maps-apis/) 🌐 | The fastest way to load those 3D cities | **Metered** | Shares the amount above. Panopta cannot count this one, so set a quota at Google |
| [`GOOGLE_STREET_VIEW_EMBED_KEY`](https://developers.google.com/maps/documentation/embed/get-api-key) 🌐 | Street View inside the camera panel | **Free**, needs a billing account | [Unlimited](https://developers.google.com/maps/documentation/embed/usage-and-billing) |
| [`SENTINEL_HUB_CLIENT_ID`](https://dataspace.copernicus.eu/) and `SENTINEL_HUB_CLIENT_SECRET` | Sentinel-2 at 10 m on any date, burn scars, plant health, radar through cloud | **Free** | [10,000 requests and 10,000 processing units a month](https://documentation.dataspace.copernicus.eu/Quotas.html) |
| [`MAPILLARY_CLIENT_TOKEN`](https://www.mapillary.com/dashboard/developers) | Street-level photos | **Free, generous** | [50,000 tiles a day, 60,000 lookups a minute](https://www.mapillary.com/developer/api-documentation) |
| [`PLANET_API_KEY`](https://www.planet.com/) | Monthly pictures of the whole Earth at 4.8 m | **Paid**, or a free education account | None |

### Air, sea and space

| Key | What it adds | Cost | Free limit |
|---|---|---|---|
| [`OPENSKY_CLIENT_ID`](https://opensky-network.org/my-opensky/account) and `OPENSKY_CLIENT_SECRET` | Aircraft worldwide every 90 seconds, not every 20 minutes | **Free** | [4,000 credits a day; 400 without an account](https://openskynetwork.github.io/opensky-api/rest.html) |
| [`GFW_API_TOKEN`](https://globalfishingwatch.org/our-apis/) | Fishing activity | **Free, generous**, non-commercial | [50,000 requests a day](https://globalfishingwatch.org/our-apis/documentation/docs/license-rate-limits) |
| [`LL2_API_TOKEN`](https://thespacedevs.com/) | More than 15 launch-schedule requests an hour | **Paid** (support on Patreon) | 15 an hour without it, which is enough |
| `SDR_AIRCRAFT_URL` | Aircraft from your own antenna. An address on your network, not a key | Your own hardware | Unlimited |

### Hazards and weather

| Key | What it adds | Cost | Free limit |
|---|---|---|---|
| [`FIRMS_MAP_KEY`](https://firms.modaps.eosdis.nasa.gov/api/map_key/) | Active fires close to real time, in place of the daily files | **Free, generous** | [5,000 requests in 10 minutes](https://firms.modaps.eosdis.nasa.gov/api/map_key/) |
| [`OPENAQ_API_KEY`](https://explore.openaq.org/register) | Official air-quality stations | **Free, generous** | [60 a minute, 2,000 an hour](https://docs.openaq.org/using-the-api/rate-limits) |
| [`PURPLEAIR_API_KEY`](https://develop.purpleair.com/) | Neighbourhood air sensors | **Metered**, with points | [1 million points for a new account](https://community.purpleair.com/t/api-pricing/4523), then from $10 |
| [`RELIEFWEB_APPNAME`](https://apidoc.reliefweb.int/parameters#appname) | Ongoing disasters from the United Nations. A name they approve, not a key | **Free, generous** | [10,000 calls a day](https://apidoc.reliefweb.int/) |

### Traffic and cameras

| Key | What it adds | Cost | Free limit |
|---|---|---|---|
| [`TOMTOM_API_KEY`](https://developer.tomtom.com/) | Live traffic colours, and real speeds in the traffic simulation | **Free, generous** | [50,000 tiles a day](https://developer.tomtom.com/pricing). Panopta stops at 20,000 (`TOMTOM_DAILY_TILES`) |
| [`WINDY_API_KEY`](https://api.windy.com/keys) | Tens of thousands of webcams | **Free** | Small pictures, whose [links end after 10 minutes](https://api.windy.com/webcams/docs) |
| [`YOUTUBE_API_KEY`](https://console.cloud.google.com/apis/library/youtube.googleapis.com) | Live streams near the view | **Free** | [100 searches a day](https://developers.google.com/youtube/v3/determine_quota_cost) |
| [`NPS_API_KEY`](https://www.nps.gov/subjects/developer/get-started.htm) | US national park webcams | **Free, generous** | [1,000 requests an hour](https://api.data.gov/docs/developer-manual), the usual amount for this kind of key |
| [`WI511_API_KEY`](https://511wi.gov/developers/doc), [`GA511_API_KEY`](https://511ga.org/developers/doc), [`LA511_API_KEY`](https://www.511la.org/developers/doc), [`ON511_API_KEY`](https://511on.ca/developers/doc) | Live road cameras in Wisconsin, Georgia, Louisiana and Ontario | **Free** | [10 calls a minute](https://511wi.gov/developers/doc) in Wisconsin |
| [`TARKTEE_API_KEY`](https://tarktee.transpordiamet.ee/assets/datex/DATEX_II_Estonian_profile_Tark_Tee.pdf) | Estonian road-weather cameras | **Free**, after registration | Not published |
| [`OPENAIP_API_KEY`](https://www.openaip.net/) | Airspace worldwide in 3D (the United States works without it) | **Free**, non-commercial | Not published |
| [`TRANSITLAND_API_KEY`](https://www.transit.land/documentation#signing-up-for-an-api-key) | More bus routes | **Free** | [10,000 queries a month](https://www.transit.land/documentation/plans-and-billing) |

### News, sensors and places

| Key | What it adds | Cost | Free limit |
|---|---|---|---|
| [`WORLDNEWSAPI_KEY`](https://worldnewsapi.com/) | Local headlines on the map | **Free** | [50 points a day](https://worldnewsapi.com/pricing), about 45 searches |
| [`LIVEUAMAP_API_KEY`](https://liveuamap.com/promo/api) | Conflict events from Liveuamap | **Paid**, [$150 a month](https://liveuamap.com/promo/api) for 200 requests a day | None. Panopta reads at most every 5 minutes; set `LIVEUAMAP_DAILY_READS` to your plan |
| [`EBIRD_API_KEY`](https://ebird.org/api/keygen) | Birds seen near the view | **Free**, see eBird's terms | Not published |
| [`OPENCHARGEMAP_API_KEY`](https://openchargemap.org/site/develop/api) | Charging stations | **Free** | Not published |
| [`OPENCELLID_API_KEY`](https://opencellid.org/register) | Mobile phone towers | **Free** | [1,000 requests a day](https://wiki.opencellid.org/docs/api/errors) |
| [`EIA_API_KEY`](https://www.eia.gov/opendata/register.php) | United States electricity demand without the shared demo key's low limit | **Free** | Not published |
| [`WORLDPOP_API_KEY`](https://api.worldpop.org/) | More population counts | **Free** | [1,000 calls a day](https://www.worldpop.org/sdi/api_rate_limits) even without it |
| `GITHUB_TOKEN` | A higher limit when the GhostMaps files are listed | **Free** | Works without it |

## Good to know

- **Nothing is bought by surprise.** Panopta counts what `GOOGLE_MAPS_API_KEY` and `TOMTOM_API_KEY` load and stops before the free
  amount ends. Set a quota and a budget in Google Cloud as well: only Google sees everything your key does.
- **Your keys are never shown again.** The app says whether a key is set, never its value, and a connected AI app cannot read or change them.
- **Never commit `.env`.** It is git-ignored, and GitHub's secret scan fails the build when a key is found in the code.
- Layers that have a licence of their own, such as non-commercial data, are listed in [DATA_SOURCES.md](DATA_SOURCES.md).
