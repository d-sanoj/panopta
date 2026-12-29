<p align="center">
  <img src="app/views/static/earth/panopta-loading.svg" alt="Panopta logo" width="140">
</p>

<h1 align="center">Panopta</h1>

<p align="center"><b>The whole world, live, on one globe. Ask your AI app a question and watch the answer appear on it.</b></p>

<p align="center">
  <img src="https://img.shields.io/badge/layers-390-F2C14D?style=flat-square&labelColor=111111" alt="390 layers">
  <img src="https://img.shields.io/badge/API%20keys%20needed-none-F2C14D?style=flat-square&labelColor=111111" alt="No API keys needed">
  <img src="https://img.shields.io/badge/MCP-61%20tools-F2C14D?style=flat-square&labelColor=111111&logo=modelcontextprotocol&logoColor=white" alt="61 MCP tools">
  <img src="https://img.shields.io/badge/Python-3.13-F2C14D?style=flat-square&labelColor=111111&logo=python&logoColor=white" alt="Python 3.13">
  <img src="https://img.shields.io/badge/FastAPI-111111?style=flat-square&logo=fastapi&logoColor=F2C14D" alt="FastAPI">
  <img src="https://img.shields.io/badge/CesiumJS-111111?style=flat-square&logo=cesium&logoColor=F2C14D" alt="CesiumJS">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#ask-the-globe-through-mcp">MCP</a> ·
  <a href="#explore-it-yourself">The globe</a> ·
  <a href="FEATURES.md">Features</a> ·
  <a href="DATA_SOURCES.md">Data sources</a> ·
  <a href="API_KEYS.md">API keys</a> ·
  <a href="#documentation">Documentation</a>
</p>

<p align="center">
  <img src="assets/readme/globe.webp" alt="The Panopta globe turning, with live aircraft and satellites around it" width="100%">
</p>

Panopta is a 3D globe of what is happening on Earth right now: aircraft, ships, satellites, weather, earthquakes, fires, cameras, news,
power, transport and more, on real terrain and satellite imagery. It runs on your own computer and reads open, public sources.

Turn layers on by hand, or connect an AI app through [MCP](https://modelcontextprotocol.io) and just ask.

| At a glance | |
|---|---|
| **390 layers** | From [public sources](DATA_SOURCES.md) in 13 groups, each with its provider and terms |
| **No key, no account** | Everything here works without one; [optional keys](API_KEYS.md) add a few extras |
| **Any MCP client** | 61 tools to search, compare, draw and work every switch of the map |
| **Runs at home** | No tracking, no built-in AI, nothing sent to an AI service by Panopta |

---

## Ask the globe through MCP

Panopta has no AI of its own. Your AI app does the thinking, Panopta gives it the live data and the globe. **There are no ready-made markers:
for every question the app writes its own drawing**, so the answer looks like the question. Every recording below was
made over MCP with real data, live or historical.

<table>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>“Show me flights from India to Japan”</b></p>
      <img src="assets/readme/mcp-flights.webp" alt="Arcs from Indian airports to Japan over a dark globe, with aircraft on them" width="100%">
      <p align="center"><sub>337 ways to fly, direct or with one stop, and the 34 aircraft on them right now</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>“How hard did the ground shake in Turkey in February 2023?”</b></p>
      <img src="assets/readme/mcp-shaking.webp" alt="A glowing orange mountain of shaking intensity over southern Turkey" width="100%">
      <p align="center"><sub>The shaking itself as a landscape: the higher, the stronger</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>“Show me hurricane Milton”</b></p>
      <img src="assets/readme/mcp-hurricane.webp" alt="A spiral storm moving along its track from the Gulf of Mexico across Florida" width="100%">
      <p align="center"><sub>Its path, its strength at every point, and the storm turning as it moves</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>“How busy is the sky right now?”</b></p>
      <img src="assets/readme/mcp-sky.webp" alt="Purple and orange mountains of air traffic over North America and Europe" width="100%">
      <p align="center"><sub>Every aircraft in the air, turned into mountains of traffic</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>“Show me the February 2023 earthquake in Turkey”</b></p>
      <img src="assets/readme/mcp-earthquake.webp" alt="Two rings spread from the epicentre while labels give the arrival time in each town" width="100%">
      <p align="center"><sub>Both shock waves spreading out, the clock running, and when each town felt it</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>“Show me nuclear power by country in Europe”</b></p>
      <img src="assets/readme/mcp-nuclear.webp" alt="European countries raised as blocks, France far above the rest" width="100%">
      <p align="center"><sub>Countries raised by how much they can produce</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>“Show me the cables that carry the internet across the Atlantic”</b></p>
      <img src="assets/readme/mcp-cables.webp" alt="Glowing cables with moving lights between America, Europe and Africa" width="100%">
      <p align="center"><sub>Light running along every cable, from landing point to landing point</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>“Show me every satellite around the Earth”</b></p>
      <img src="assets/readme/mcp-satellites.webp" alt="The Earth inside a shell of blue dots with a ring of pink satellites far outside" width="100%">
      <p align="center"><sub>16,000 objects at their true height: low orbit, navigation, geostationary</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>“Where is the world burning now?”</b></p>
      <img src="assets/readme/mcp-fires.webp" alt="Orange six-sided columns across Africa, higher where there are more fires" width="100%">
      <p align="center"><sub>A day of satellite fire detections, stacked where they are densest</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>“Which planes are around Tokyo, and where did they come from?”</b></p>
      <img src="assets/readme/mcp-tokyo.webp" alt="Golden flight trails converging on Tokyo over a satellite image of Japan" width="100%">
      <p align="center"><sub>The path each one has flown, fading behind it</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>“Show me the wind and temperature over Europe”</b></p>
      <img src="assets/readme/mcp-weather.webp" alt="A coloured weather field over Europe with pressure lines and moving wind" width="100%">
      <p align="center"><sub>Temperature as colour, pressure as lines, wind as moving streaks</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>“Show this week's earthquakes in the order they happened”</b></p>
      <img src="assets/readme/mcp-timeline.webp" alt="Earthquakes appearing one after another around Indonesia above a timeline" width="100%">
      <p align="center"><sub>A timeline to play, pause and drag</sub></p>
    </td>
  </tr>
</table>

Everything drawn can be clicked for its details. **Clean map** (the × in the map controls) takes it all away again.

### Connect in three steps

<table>
  <tr>
    <td width="42%" valign="top">
      <br>
      <b>1.</b> Press the yellow <b>MCP</b> button on the map.<br><br>
      <b>2.</b> Press <b>Copy prompt</b> and paste it into your AI app on the same computer, such as Claude Code. Nothing else has to be set up.<br><br>
      <b>3.</b> Ask. The app has the map for half an hour, or until you press <b>Disconnect</b>.<br><br>
      <sub>The code in the prompt works once, within five minutes.</sub>
    </td>
    <td width="58%"><img src="assets/readme/mcp-connect.webp" alt="Pressing the MCP button: the menu drips open like a drop of glass and the app connects" width="100%"></td>
  </tr>
</table>

To give an app Panopta's tools for good, add them once:

| App | How |
|---|---|
| **Claude Code** | `claude mcp add --scope user --transport http panopta http://127.0.0.1:4173/mcp` |
| **Claude app** | With Panopta running, open `http://127.0.0.1:4173/api/v1/connect/panopta.mcpb` and press Install |
| **Any other client** | The address `http://127.0.0.1:4173/mcp` |
| **A client that starts its own server** | `uv run --directory /path/to/panopta python -m app.mcp_server` |

### From your words to the picture

A connected app does not guess. It goes through steps, and Panopta checks each one before the next opens.

```mermaid
flowchart LR
  Q(["Your question"]) --> A["Understand<br/>what, where, when"]
  A --> P["Plan<br/>one specialist per<br/>kind of data"]
  P --> D["Query<br/>live layers"]
  D --> S["Design<br/>and draw"]
  S --> R["Look at the picture<br/>and improve it"]
  R --> E(["Answer with<br/>its sources"])
  S -. "not right yet" .-> S
```

- **It understands loose questions.** “Flights from India to Japan” also means the ones with a stop, and the aircraft on them now.
- **It works as a team.** The app starts one helper for each kind of data, side by side, on a fast, mid-sized model of its choice.
- **It writes code, safely.** Queries and drawings run in closed sandboxes that reach no network, file or key.
- **It can be anything.** 36 building blocks (heat, contours, waves, shells, storms, routes, columns, clouds, timelines, 3D models …) or pure code.
- **It is honest.** A source that is down is never counted as zero, an estimate is called one, and every number needs a source.
- **The map stays yours.** The app sees no keys and no files, and your view moves only when you ask for it.

<details>
<summary><b>More to ask</b></summary>
<br>

| To | Say |
|---|---|
| **Compare** | “Compare the air in Delhi and Beijing” · “Which country has the most active fires?” |
| **Relate** | “Which nuclear plants are within 200 km of this week's earthquakes?” |
| **Explain** | “What is happening around Taiwan?” · “Brief me on Iceland” |
| **Follow** | “Follow the space station” · “When does it pass over me next?” |
| **Control** | “Switch to night vision” · “Loop the radar” · “Turn on submarine cables” |
| **Change it** | “Make it blue” · “Only the ones above 10,000 metres” |

</details>

The full guide: [Connecting through MCP](docs/CONNECT-THROUGH-MCP.md).

---

## Explore it yourself

<table>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>Fly along with any aircraft</b></p>
      <img src="assets/readme/flight-view.webp" alt="An airliner over the Alps, the camera swinging from behind it to its side" width="100%">
      <p align="center"><sub>Chase, cockpit or free camera, with its route, height and speed</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>Ride the space station</b></p>
      <img src="assets/readme/iss-ride.webp" alt="The International Space Station close up, its solar wings turning past above the blue edge of the Earth" width="100%">
      <p align="center"><sub>As a detailed model at its real place in orbit, like any of 16,000 satellites</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>3D buildings everywhere</b></p>
      <img src="assets/readme/new-york.webp" alt="Lower Manhattan with charcoal buildings and coloured landmarks" width="100%">
      <p align="center"><sub>Real heights and roofs, and landmarks as detailed models</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>Traffic on every road</b></p>
      <img src="assets/readme/traffic.webp" alt="Cars moving around the towers and roundabouts of Dubai" width="100%">
      <p align="center"><sub>A simulation that keeps lanes, queues and turns, by local time of day</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>Terrain you can fly through</b></p>
      <img src="assets/readme/everest.webp" alt="The camera flying past the snow-covered summit of Everest" width="100%">
      <p align="center"><sub>Down to one metre in the United States and New Zealand</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>The wind of the whole planet</b></p>
      <img src="assets/readme/wind.webp" alt="Wind streaks swirling over the North Atlantic" width="100%">
      <p align="center"><sub>Live forecast wind, by speed, temperature or pressure</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>Clusters that open as you come closer</b></p>
      <img src="assets/readme/clusters.webp" alt="Numbered bubbles over Europe splitting into smaller ones" width="100%">
      <p align="center"><sub>21,000 power plants, coloured by fuel</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>Find and switch on any layer</b></p>
      <img src="assets/readme/layers.webp" alt="Searching for earthquakes in the layer panel and switching them on" width="100%">
      <p align="center"><sub>Search 390 layers by name or topic</sub></p>
    </td>
  </tr>
</table>

### And a few postcards

<table>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>Las Vegas</b></p>
      <img src="assets/readme/sphere.webp" alt="Circling the Las Vegas Sphere while the Earth turns on its screen" width="100%">
      <p align="center"><sub>The Sphere, playing the Earth</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>Grand Canyon</b></p>
      <img src="assets/readme/grand-canyon.webp" alt="The camera gliding over the cliffs of the Grand Canyon" width="100%">
      <p align="center"><sub>Terrain and satellite imagery</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>Europe at night</b></p>
      <img src="assets/readme/night-lights.webp" alt="City lights of Europe at night" width="100%">
      <p align="center"><sub>Lights seen from orbit</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>Ring of Fire</b></p>
      <img src="assets/readme/earthquakes.webp" alt="Earthquake clusters along the plate boundaries of the western Pacific" width="100%">
      <p align="center"><sub>A week of earthquakes and the plate edges</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>Southern California</b></p>
      <img src="assets/readme/airspace.webp" alt="Blue and purple airspace volumes over Los Angeles and San Diego" width="100%">
      <p align="center"><sub>Controlled airspace in 3D</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>Satellites</b></p>
      <img src="assets/readme/satellites.webp" alt="The ring of geostationary satellites around the Earth" width="100%">
      <p align="center"><sub>The geostationary ring, 35,786 km up</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>New York</b></p>
      <img src="assets/readme/manhattan.webp" alt="Lower Manhattan with One World Trade Center" width="100%">
      <p align="center"><sub>Lower Manhattan</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>Rain and lightning</b></p>
      <img src="assets/readme/radar.webp" alt="Rain radar and lightning over the east of the United States" width="100%">
      <p align="center"><sub>Live radar over North America</sub></p>
    </td>
  </tr>
</table>

## What is inside

| Topic | What you find |
|---|---|
| **Air and space** | Every tracked aircraft with its route and trail, 16,000 satellites with orbits and passes, the ISS with live telemetry, launches, airspace, meteors, the Sun, Moon and planets |
| **Sea and land** | Ships, trains, ferries, 60 transit operators, bike and scooter sharing, railways, runways, bus routes, traffic simulation |
| **Hazards** | Earthquakes, volcanoes, fires, floods, tsunamis, storms with their forecast cones, landslides, official warnings |
| **Weather** | Radar, lightning, clouds, animated global wind, air quality, aurora, a timeline of the last hours |
| **Cameras** | Road, wildfire, volcano and river cameras, many with live video, projected onto the globe |
| **3D world** | Buildings everywhere, landmark models, national and photographed city models, 3D vehicles and spacecraft |
| **Imagery** | New satellite pictures of any place, a time machine back to 2014, before and after with a swipe |
| **Infrastructure** | Power plants, wind turbines, dams, data centres, pipelines, submarine cables, internet outages |
| **Media** | 22,000 radio stations with a tuner, news on the map, NASA and ESA broadcasts |
| **Tools** | Directions, address search worldwide, file import (GeoJSON, KML, GPX), world clock, drone check, share links, 15 languages |

The whole list: [FEATURES.md](FEATURES.md).

---

## Quick start

You need [uv](https://docs.astral.sh/uv/) and a computer with a graphics card. Panopta is made for a desktop browser.

```sh
git clone https://github.com/d-sanoj/panopta.git
cd panopta
uv sync --locked
uv run fastapi dev --port 4173
```

Open **http://127.0.0.1:4173**. The API and its documentation are at [/docs](http://127.0.0.1:4173/docs).

<details>
<summary><b>With Docker</b></summary>
<br>

```sh
docker compose up --build
```

The app listens on `127.0.0.1:4173`, reads `.env` if there is one, and keeps its cache in a volume. MCP needs the app without Docker:
in a container every request looks as if it came from another computer, and Panopta refuses those.

</details>

<details>
<summary><b>With keys</b></summary>
<br>

Nothing needs one. To add some, copy `.env.example` to `.env`, fill in what you have, and start with:

```sh
uv run --env-file .env fastapi dev --port 4173
```

[API_KEYS.md](API_KEYS.md) says what each key adds, what it costs and how much is free.

</details>

<details>
<summary><b>Links that open a view</b></summary>
<br>

| Add to the address | Opens |
|---|---|
| `?layers=flights,earthquakes` | With these layers on |
| `?c=35.68,139.76,12,0,50` | At a place: latitude, longitude, zoom, direction, tilt |
| `?city=new-york` | A city: `boston`, `paris`, `toronto`, `hong-kong`, `london`, `mumbai`, `singapore`, `tokyo`, `helsinki`, `lyon` |
| `?wind=1` | With the wind moving |

**Share** copies a link with everything: camera, layers, dates, searches and what is selected.

</details>

<details>
<summary><b>Keyboard shortcuts</b></summary>
<br>

| Key | Does | Key | Does |
|---|---|---|---|
| <kbd>/</kbd> | Search | <kbd>W</kbd> | Wind |
| <kbd>F</kbd> | What is on the map | <kbd>C</kbd> | Traffic cameras here |
| <kbd>G</kbd> | Whole Earth | <kbd>L</kbd> | World clock |
| <kbd>T</kbd> | 2D or 3D | <kbd>R</kbd> | Radio tuner |
| <kbd>N</kbd> | North up | <kbd>S</kbd> | Sonar sweep |
| <kbd>O</kbd> | Orbit this point | <kbd>M</kbd> | Military context |
| <kbd>+</kbd> <kbd>−</kbd> | Zoom | <kbd>U</kbd> | May I fly a drone here? |
| <kbd>1</kbd>–<kbd>5</kbd> | Normal, thermal, night vision, CRT, black and white | <kbd>V</kbd> | Hide every panel |
| <kbd>I</kbd> | Import a map file | <kbd>?</kbd> | All shortcuts |

</details>

---

## Privacy and safety

- Panopta runs on your computer. There is no account, no analytics and no tracking.
- It contacts the public sources of the layers you turn on, and no AI service. What your own AI app sends is between you and that app.
- Keys stay in `.env`. The app shows whether one is set, never its value, and a connected app can neither read nor change them.
- MCP listens on this computer only. An app gets the open map only with a code that you copied for it.
- Positions, warnings and forecasts can be late, partial or wrong. **Do not use Panopta for navigation, flying or in an emergency.**

## How it is built

[FastAPI](https://fastapi.tiangolo.com/) collects, caches and serves the data. The browser draws it with [CesiumJS](https://cesium.com/platform/cesiumjs/)
and WebGL, in plain JavaScript modules: no framework and no build step.

```text
app/
├── controllers/          HTTP routes, all under /api/v1
├── services/             search, places, jobs for connected apps, refresh of the stored lists
│   └── feeds/            one module for each family of sources
├── data/                 bundled lists: cities, airports, landmarks, outlines
├── mcp_server.py         the MCP server, 61 tools
└── views/static/earth/   the globe: layers, aircraft, satellites, buildings, weather …
    └── sandbox/          the building blocks for an app's own drawings
assets/                   pictures of these documents
docs/                     architecture, MCP guide, controls, source health
scripts/                  browser checks and generators
tests/                    Python and JavaScript unit tests
```

```sh
uv run pytest -q                                                       # Python, no network needed
node --import ./tests/js/setup.mjs --test 'tests/js/*.test.mjs'        # browser modules
uv run --with playwright==1.58.0 python scripts/smoke.py --only wind   # one check in a real browser
```

GitHub runs the tests, 76 browser checks, a real MCP client, the Docker image, code scanning and a library audit on every push.

## Documentation

| Read | To know |
|---|---|
| [FEATURES.md](FEATURES.md) | Everything Panopta can do |
| [DATA_SOURCES.md](DATA_SOURCES.md) | Every layer, who provides it and on what terms |
| [API_KEYS.md](API_KEYS.md) | Which keys exist, what they add, what is free |
| [docs/CONNECT-THROUGH-MCP.md](docs/CONNECT-THROUGH-MCP.md) | How a connected app works the map |
| [docs/CONTROLS.md](docs/CONTROLS.md) | Every control such an app can use, and the eight it cannot |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How it is built |
| [docs/SOURCE-HEALTH.md](docs/SOURCE-HEALTH.md) | Which sources answered at the last check |
| [docs/TODO.md](docs/TODO.md) | What is still open |
| [AGENTS.md](AGENTS.md) | Rules for coding agents that work on Panopta |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | Licences of the code, models and styles it uses |
| [3D model credits](app/views/static/models/CREDITS.md) | Who made each model |

## Credits and licence

Panopta stands on open data and open source: thank you to everyone behind the [sources](DATA_SOURCES.md), the
[libraries](THIRD_PARTY_NOTICES.md) and the [3D models](app/views/static/models/CREDITS.md).

Panopta is a non-commercial project. Some sources allow only non-commercial use; they are
[listed separately](DATA_SOURCES.md#non-commercial-and-special-terms). A licence for Panopta's own code has not been chosen yet.
