# Features

Everything Panopta does. Where the data comes from is in [DATA_SOURCES.md](DATA_SOURCES.md); a 🔑 marks what needs a key, and
[API_KEYS.md](API_KEYS.md) says what each key costs.

[MCP](#connect-an-ai-app-mcp) · [Globe](#globe-and-camera) · [3D world](#the-3d-world) · [Moving things](#aircraft-satellites-and-ships) ·
[Transport](#transport-and-traffic) · [Hazards and weather](#hazards-and-weather) · [Cameras](#cameras-and-street-level) ·
[Imagery](#imagery) · [Infrastructure](#infrastructure-and-places) · [Radio and news](#radio-and-news) · [Tools](#tools) · [Look](#look)

<table>
  <tr>
    <td width="33%"><img src="assets/features/grand-canyon.webp" alt="The Grand Canyon in 3D terrain" width="100%"><p align="center"><sub>Terrain of the Grand Canyon</sub></p></td>
    <td width="33%"><img src="assets/features/railways.webp" alt="Railway lines drawn over the map" width="100%"><p align="center"><sub>Railways, drawn as raised tracks</sub></p></td>
    <td width="33%"><img src="assets/features/seafloor.webp" alt="The sea floor in 3D with the water taken away" width="100%"><p align="center"><sub>The sea floor without the sea</sub></p></td>
  </tr>
</table>

## Connect an AI app (MCP)

Panopta has no AI of its own. An app you already use connects, reads the data and works the map.

| Feature | What it does |
|---|---|
| **Copy one prompt** | The yellow MCP button gives you a prompt to paste into your AI app. Its code works once, within five minutes |
| **Ask in Panopta** | Once connected, a chat opens beside the map. What you type goes to your AI app, and its steps, drawings and answers show there. It folds into the MCP button, and Stop stops the work |
| **62 tools** | Search, count, rank, compare and combine every layer inside real borders; routes, passes, briefs, tracks |
| **The app draws** | It writes its own code for every answer, in a closed sandbox, from 36 building blocks or from nothing |
| **Steps with checks** | Question, plan, queries, design, drawing, review, answer. Panopta checks each step before the next one opens |
| **A team of specialists** | One helper for each kind of data, all at the same time, on a model the app chooses |
| **Every control** | 177 buttons, switches and settings of the map by name ([list](docs/CONTROLS.md)); nine stay yours: files, keys, consent, the base map |
| **Follow-ups** | “Make it blue”, “only the large ones”: an answer can be read, changed and taken over |
| **Click for details** | Everything drawn opens the same card as in a normal layer |
| **Live drawings** | A drawing can follow moving things and keep itself current |
| **You decide** | The chat shows what the app is doing. Disconnect at any time; unused for half an hour, the connection ends by itself |

More: [Connecting through MCP](docs/CONNECT-THROUGH-MCP.md).

## Globe and camera

| Feature | What it does |
|---|---|
| **One real globe** | Satellite imagery and terrain from space down to a street, with names of countries, seas and places |
| **Search** | Places and addresses worldwide, coordinates, call signs of flights, and layers. Each address says whether it is exact |
| **Two places at once** | Type `Dallas and New York` to pin both, with the distance and flight time |
| **Click to fly there** | A click on anything goes to it. Aircraft and satellites stay where they are, with their path or orbit |
| **Lit up on the ground** | A selected country, airport, dam, port or building, or the area of a warning, shines in its true outline; a spot gets a ring |
| **Heat maps you can click** | One thing is selected, a crowded spot opens up, and maps of ship traffic, people and land cover tell the number at the spot |
| **2D, 3D, north, orbit** | Tilt, turn north up, circle a point, or see the whole Earth with one key |
| **Links** | Share copies the view with its layers, dates and selection |
| **Clean map** | The × in the map controls takes away layers, drawings and the selection |
| **Shortcuts** | Press <kbd>?</kbd> for all of them |

## The 3D world

| Feature | What it does |
|---|---|
| **Buildings everywhere** | With their real heights and roof shapes, standing on the terrain |
| **Landmarks** | Detailed models of well-known places, renewed one by one when their makers change them |
| **National models** | Japan, the Netherlands and Switzerland from their official 3D data |
| **Photographed cities** | Hong Kong, Helsinki and Lyon as textured models |
| **Photorealistic cities** 🔑 | Google's 3D cities, also through Cesium ion |
| **Terrain** | Worldwide; down to one metre in the United States and New Zealand |
| **Sea floor** | Take the water away and see trenches and ridges |
| **3D models** | Over 200 aircraft and helicopter types, ships, trains, buses, about 200 spacecraft and rocket stages, launch rockets, and what stands on the map: wind turbines, dams, cameras, chargers, masts, measuring stations ([credits](app/views/static/models/CREDITS.md)) |

## Aircraft, satellites and ships

| Feature | What it does |
|---|---|
| **Live aircraft** | Worldwide, and every few seconds near the view, with photo, type, operator and registration. Challenger, Legacy and Praetor jets are drawn as their exact version where it is known |
| **Routes and trails** | Where a flight came from, where it goes and the path it has flown |
| **Flight view** | Chase, cockpit or free camera, with the aircraft in 3D and its height, speed and course |
| **Military and emergency flights** | Shown apart, with the emergency codes 7500, 7600 and 7700 in red |
| **Satellites** | About 20,000 objects at their true height, by class: stations, imaging, weather, navigation, Starlink, debris. TESS and the James Webb telescope stand at their real distance, far beyond the others |
| **Docked ships** | The card of a space station lists the ships docked there; each opens with its own model and orbit |
| **Orbits and passes** | The orbit of a satellite, the ground it sees, and when it next rises over a place |
| **Zoom to a satellite** | Zooming in on a selected satellite stays with it as it flies, down to its 3D model, and out again to the whole Earth |
| **Ride along** | Follow a satellite in orbit; the space station with NASA's live telemetry and video |
| **Launches** | Coming and recent launches with pad, rocket and mission |
| **Airspace** | Controlled and restricted airspace in 3D, and temporary flight restrictions |
| **Ships** | The Baltic, Norway and Washington's ferries live, with a view from the bridge; replay of a historical ship file |

## Transport and traffic

| Feature | What it does |
|---|---|
| **Buses, trams, trains, ferries** | Live from 358 transit feeds in 22 countries and several national railways |
| **Bikes and scooters** | Stations and free vehicles from shared systems worldwide |
| **Railways, runways, bus routes** | Railway lines drawn as tracks, runways with their real outline, bus lines in their colours |
| **Traffic simulation** | Vehicles on every road, that keep lanes, queue and turn, by road class and local time |
| **Live traffic** 🔑 | TomTom's traffic colours, which also set the simulation's speeds |
| **Roads and airports** | Roadworks, closures, road weather and airport delays where agencies publish them |

## Hazards and weather

| Feature | What it does |
|---|---|
| **Earthquakes** | From several networks, with plate edges, shaking and nearby places |
| **Fires** | Satellite detections of the last day and the outlines of large wildfires |
| **Storms** | Tropical storms with forecast track and cone |
| **Floods, volcanoes, tsunamis, landslides** | Official warnings and observations |
| **Warnings** | National weather warnings of the United States, Canada and Europe |
| **Radar, clouds, lightning** | Live, with a timeline of the last hours to play |
| **Wind** | The whole planet's wind moving, coloured by speed, temperature or pressure, from two forecast models |
| **Air, sun and space** | Air quality, aurora, geomagnetic storms, meteors, radiation readings, weather balloons |
| **Water** | River gauges, tide gauges, buoys, waves and currents |
| **Buoys and beacons** | The channel, cardinal, danger and special marks of a harbour in 3D, with their colour, shape and light. Not for navigation |

## Cameras and street level

| Feature | What it does |
|---|---|
| **Road cameras** | Thousands across North America, Europe, Asia and Oceania, many with live video |
| **Mountain and volcano cameras** | Wildfire look-outs in California, volcanoes watched by the USGS |
| **Projection** | Lay a camera's picture onto the globe, and see the area it looks at |
| **Street photos** | KartaView and Panoramax; Mapillary 🔑 and Google Street View 🔑 |
| **More webcams** 🔑 | Windy, YouTube live streams, US national parks |

## Imagery

| Feature | What it does |
|---|---|
| **Recent pictures** | The newest clear Sentinel-2 scenes of any place |
| **Time machine** | High-resolution pictures back to 2014, yearly mosaics since 2018, daily satellite views |
| **Before and after** | Two dates side by side with a swipe |
| **Data Library** | 90 more maps and data sets, read straight from the agencies that make them: aerial photos, relief, geology, seas, infrastructure, hazards and others |
| **More of Sentinel, and Planet** 🔑 | Burn scars, plant health, radar through clouds; monthly pictures of the whole Earth |

## Infrastructure and places

| Feature | What it does |
|---|---|
| **Energy** | About 21,000 power plants by fuel, wind turbines, dams, grids and their demand |
| **Networks** | Submarine cables with landing points, pipelines, data centres, internet outages |
| **Countries** | Click one for its people, economy, health and more |
| **Around a point** | Find hospitals, schools, pharmacies and other places nearby; Wikipedia articles and photos |
| **Nature and history** | Wildlife sightings, shipwrecks, ancient places, historical landslides and tsunamis |

## Radio and news

| Feature | What it does |
|---|---|
| **World radio** | About 22,000 stations on the map, with a tuner that flies from one to the next |
| **News** | Headlines and reported events where they happen |
| **Broadcasts** | NASA and ESA streams |
| **Your own antenna** | Aircraft from a receiver on your network, or from an RTL-SDR stick in the browser (not yet tried with a real one) |

## Tools

| Feature | What it does |
|---|---|
| **Directions** | Drive, walk or cycle, with steps and a flight along the route |
| **Import** | GeoJSON, KML, KMZ, GPX, CSV and ship position files. They stay on your computer |
| **World clock and replay** | Set the globe's time, and replay the aircraft of the last hours |
| **Drone check** | What is known about flying a drone here. A help, never a permission |
| **Sonar and nearby** | Sweep the surroundings of a point for everything that is loaded |
| **Refresh data** | Fetch new airports, cities, landmarks and other stored lists; only what changed is loaded |
| **Data credits** | Every source, 3D model and library with its terms, behind the *i* at the top right, with a search |

## Look

| Feature | What it does |
|---|---|
| **Styles** | Normal, thermal, night vision, CRT, black and white |
| **Detection labels** | Frames and names on what is in view, with a setting for how many |
| **Clusters** | Crowded places become one numbered bubble that opens as you come closer |
| **Clean view** | Hide every panel with <kbd>V</kbd> |
| **15 languages** | The whole interface |
