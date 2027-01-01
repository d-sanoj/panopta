# Connecting through MCP

Panopta has no assistant of its own. An MCP client you already use (Claude Code, for example) works the map,
with every tool, action and setting the map has, and you can talk with it on the map itself. This page says how to connect one, what it can do and how it is built.

## Connect one

<table>
  <tr>
    <td width="50%"><img src="../assets/connect-through-mcp/copy-prompt.webp" alt="The MCP button with Copy prompt below it" width="100%"><p align="center"><sub>Before: copy the prompt</sub></p></td>
    <td width="50%"><img src="../assets/connect-through-mcp/connected.webp" alt="The card of a connected app: its steps, what it drew, Fly there and Remove" width="100%"><p align="center"><sub>After: what the app is doing, and what it drew</sub></p></td>
  </tr>
</table>

1. On the map, press the yellow **MCP** button beside the search bar, then **Copy prompt**. The prompt has a code in it,
   which works once, within five minutes. The small arrow shows the prompt itself, and the
   round one replaces it with a new one.
2. Paste it into the AI app. Nothing has to be set up first:
   - An app that has Panopta's MCP tools calls `connect_globe`, which tells it how to work and lists the tools, and then
     `control_globe` with up to eight tool calls at a time.
   - An app that has a terminal but not the tools (Claude Code, for example) runs the command in the prompt. The answer
     holds the same instructions and tools, and the command that uses them. The app may ask you to allow it.
3. A chat opens beside the map. It lists what the client does and draws. **–** folds it into the MCP button, which then has a
   green ring, and a dot when an answer came; the button opens it again. **Disconnect**, closing the tab, or half an hour
   without use ends the connection. Reloading the page does not.

## Ask in Panopta

Type in the chat, and the client does it on the map and answers there. The conversation also stays in the client, where you can
go on typing as before: a question from Panopta shows there as something the client received, not as a message of yours.

| It says | Meaning |
|---|---|
| Listening | The client waits for your next question |
| Working | It has your question. **Stop** ends the work, and it listens again |
| Not listening | It has ended its turn. Your question is kept; any message in the client, such as "go on", starts it again |

Keep the client's chat open. How long it listens depends on the client. One that can run a command in the background (Claude Code)
waits up to an hour at a time, for almost nothing. Others call `next_request` about once a minute, which uses a little of your plan each time, so
they rest after ten minutes without a question. The conversation is kept in memory only, and goes when the server stops.

## Other ways to connect

A chat without a terminal needs the tools. For the Claude app, press the arrow beside **Copy prompt**, then **Add Panopta to
the Claude app**, open the downloaded file and press Install; new chats then have them. For other clients, give them the address
`http://127.0.0.1:4173/mcp`, which the web app serves itself. In Claude Code, once, for every folder:

```sh
claude mcp add --scope user --transport http panopta http://127.0.0.1:4173/mcp
```

An app that runs on someone else's computers (claude.ai or ChatGPT in a browser) cannot reach a Panopta on yours. In Docker, Panopta
sees requests as coming from another computer and refuses them.

A client can also start its own server:

```sh
uv run python -m app.mcp_server               # a client starts it and talks over stdin and stdout
uv run python -m app.mcp_server --http 4174   # http://127.0.0.1:4174/mcp, this computer only
```

All forms offer the same 62 tools. The HTTP forms listen on loopback and refuse other host names and web pages. Unknown
arguments are refused, and a failure carries its reason.

## Three things an app can do

1. **Ask about data.** `query_layer` is the main tool; `areas` takes several places at once. Its `result_id` goes into
   `within` for a follow-up. An empty answer means "none" only when `coverage.complete` is true.
2. **Make a link.** `select_region`, `select_radius`, `select_areas` and `show_in_panopta` return a link. Nothing is
   displayed until someone opens it.
3. **Work a map that is open**, after its owner gave it the prompt above.

A shared map accepts the listed tools only. The permission is the handle that came from the code. Nothing an app says about
itself counts, and a command sent twice runs once.

| | Search box | MCP, no map shared | MCP, map shared |
|---|---|---|---|
| Find a place, switch a layer | yes | find only | yes |
| Search, count, rank, group, compare | no | yes | yes |
| Several areas, "and / or / not" | no | yes | yes |
| Draw, color, follow, undo | no | no: a link instead | yes, with a receipt |
| The app's own buttons and settings | by hand | no | yes ([list](CONTROLS.md)) |
| Files, API keys, and what deletes or costs money | by hand | no | no |
| Pins on every open globe | no | yes, with the token if one is set | yes, with the token if one is set |
| Its own code for a visual, in a closed sandbox | no | no | yes |
| Code that reaches the page, a file or an address; pressing any element | no | no | no |

`GET /api/v1/capabilities?surface=mcp|app` lists everything with its inputs, effect, permission and how the result is
verified, and, for what is not possible, why. `GET /api/v1/capabilities/layers` says the same for every layer.

## How it is built

```mermaid
flowchart TB
  C[MCP client] --> S["MCP server: app/mcp_server.py"]
  S -->|questions about data| Q["Registry: app/services/capabilities.py"]
  S -->|tool calls for a map you shared| P["Paired tab: live.py, talk.py, live.js, connect.js, ask.js"] --> D["The tools: map-tools.js"]
  D --> Q
  Q --> W["One search: workspace.py, scopes.py"]
  D --> V["Globe: globe-results.js, visuals.js, visual-sandbox.js"]
  D --> O["Actions and controls: dispatch.js, control-operator.js"]
  T["Search box"] --> L["basic.py: places, one layer on or off"]
```

`map_tools.py` holds the tools' names, arguments and instructions; `connect_globe` and the page (`GET /live/tools`) read the
same list, so what an app was told and what is accepted are the same.

| Tool | What it does |
|---|---|
| `look_at_map`, `find_capability`, `describe_layer` | What is on the map; everything Panopta has, by meaning; a layer's fields and ranges |
| `next_request` (MCP tool) | Sends the answer to the person's last question to the map's chat, and waits for the next one |
| `query_data`, `read_rows` | Search, count, filter, rank and group (also by country). Never changes the map |
| `flight_paths` | Every published way to fly between two places: direct flights, connections with one layover on one airline, their paths, and the aircraft on them now |
| `earthquake` | Which earthquake is meant (by place, time or strength), and its layers: shaken ground, outlines, fault, towns, aftershocks |
| `disaster` | The same for one storm, flood, wildfire, eruption or drought: track, winds, forecast cone or area |
| `weather_field` | Temperature, pressure and wind over an area as grids |
| `run_code` | Runs JavaScript the app wrote and shows what it draws. The only way to show an answer: Panopta has no markers or styles of its own to pick from |
| `take_picture` | A picture of the map, so the app can look at its drawing and improve it. Over MCP: `see_globe` |
| `move_camera`, `follow` | The view, only when the person asked |
| `set_layer`, `use_capability`, `remove` | Whole layers, every named action and control, and taking things back |

### A lead and specialists

The app is asked to work as a lead that starts one sub-agent for each kind of data a request needs, all at the same time.
`connect_globe` lists them; each one calls `get_specialist` with its id for its whole brief: its layers, its tools and how to
report back. `app/services/specialists.py` builds them from the live layer list, so a new layer joins the specialist of its
category by itself, and a new category brings its own. Two more are always there: `visuals`, the only one that programs, and
`controls`, for the camera, switches and settings. The app picks the model and is told that a fast, mid-sized one is enough
for every specialist. Panopta itself runs no model. An app without sub-agents does the same steps one after another.

Finding runs three at a time on the page and changes to the map run in order (`live.js`), so specialists do not wait for each other.

### One event, in layers

"Show the earthquake in Turkey in 2023" is about one event and the area it reached, not a dot. `quakes.py` picks the event from
the USGS catalog (back to 1900) and says which others it could have been; `disasters.py` does so with the GDACS list (from about
2004). Each part comes back as a result of its own, and a part the source does not have is named as missing.

`flight_paths.py` reads the published route table. It holds flight numbers and airports but no times, days or tickets, so the answer
never promises that two flights meet. `weather_field.py` cuts its grids from the NOAA GFS field the wind layer already uses.

### Slow sources

The sources of one subject, such as the three aircraft feeds, are read at the same time (`_in_time` in `workspace.py`). One that
takes more than 18 seconds is named as missing and the rest is answered; it goes on loading for the next question. A command
that needs more than 45 seconds answers `still_working` with its `request_id`. Sending the same `request_id` again waits for that
answer; nothing runs twice. If the map stops answering in the middle (its tab closed, reloaded or put to sleep, or out of
memory), the app hears so within about 20 to 40 seconds, the sharing ends, and the note asks it to have the person share the map again.

The page keeps the results (r1, r2, …) and the drawings (d1, …) until it closes. A result holds all its rows there, and the
app sees the count and the first ten.

### The camera belongs to the person

Finding, showing and marking never move the view. `move_camera` has to name the person's own words that ask for it, and says
no when those words ask to show or mark something. Actions that would fly somewhere to show their answer, such as weather or a
satellite pass, stay put unless going there was asked for.

### The base map belongs to the person

What an app draws lies on a layer of its own over the globe and can be taken off. Nothing is written into the base map, and no tool
or switch lets an app change it: it stays the one the person chose under Globe look. Asked for another, the app says where to choose it.

### The app's own visuals

`run_code` takes a title, the code and a legend. The code gets `map` and `console` and nothing else: rows of a result (live
positions too), borders and places, a canvas over the map redrawn as the view moves (2D or WebGL 2), and real 3D on the globe:
meshes of any shape, lines, pictures and pictures laid on the ground. Helpers do the geometry (a grid as a picture or a landscape,
points as a density, borders, tracks, labels that keep apart). A color, option or shape that cannot be used is answered with what is
taken instead, and work begun without `await` is waited for; colours and shapes are the app's own. `CODE` in `map_tools.py` is the guide the app gets. The
same request may look different the next time. That is intended.

It runs in a worker (`visual-sandbox.js`) apart from the page. The worker file is served with a policy that lets it load nothing,
and what could reach the network, storage or other workers is removed before the code starts. Code can use the finding tools and
no other: not the camera, switches, settings or keys. Each drawing it asks for is checked in the page (`visuals.js`) before
Cesium sees it, and one the globe cannot draw stops that visual only.

Queries (`run_query`) run the same way in `query-sandbox.js`, but in a hidden page on the server's other local name, so the
browser gives them a process of their own: a query that uses up its memory stops there, with a note saying so, and the map stays.
A drawing the map had to stop, or one the person cleaned away while it was made, is told as such and never as empty.

Limits: 100,000 characters of code, 6 visuals at a time, 200 three-dimensional things and 400,000 corners each, 45 seconds to
set up, and code that does not answer for 8 seconds is stopped. A mistake comes back with its line number, and the app is told
how much of the view the canvas covers.

A click on anything the code marks with `touch` opens the same detail card as a layer does. **Clean map**, the × among the map controls,
takes away drawings, results, pins, the route and every layer, and offers to undo that.

Each visual is also a list in the chat, with its legend and a button for each named thing, so the keyboard and a
screen reader reach it. The code is told when the system asks for reduced motion.

### Names that do not collide

"Satellites" is a heading in the sidebar. No layer is called that any more: **Brightest satellites** are about 160 objects
you can see with the naked eye, and **Other working satellites** are the active ones that no other satellite layer lists. A
request for satellites searches `all-satellites`, which is all nine lists with each satellite counted once.

### Places

- A country, state or other area in `app/data/boundaries.json.gz` is its real outline, with holes and detached parts. "Over Texas" never becomes a circle.
- "In India and Japan" is a union, "in Texas and within 100 km of Dallas" an overlap, and "except" takes an area away. These nest, and something that lies in two areas is counted once in the total.
- "Within 150 km of Dallas" is a distance on the Earth's surface. "Within 200 km of Japan" is measured from its border.
- "Near Tokyo" or "near Florida" without a distance uses 50 km, and the answer says so.
- A land border ends at the shore. For earthquakes, ships and buoys the answer adds how many lie at sea beside it, without counting them in.
- The outlines are about a kilometre exact and leave out very small islands, such as most of Lakshadweep.

## The search box

`app/services/basic.py` and `basic.js` are an allowlist. They can find a place by its name and switch one named layer on or
off; an address, a call sign, coordinates and saved views work too. Anything else gets one notice and no action, and is not sent
anywhere. The limit is in the code, not only on screen: `createBasic` receives a place finder and a layer switch and nothing
else, and the server route `GET /basic/search` reads the place index and the layer list only.

## Adding a dataset

1. Write the feed in `app/services/feeds/` with the shared `FeedClient`, and raise `FeedError` when the source fails.
2. Register the layer in `app/services/feeds/catalog.py` (or in `app/services/library.py`): its ID, name, sources, how often it refreshes, and whether it is read worldwide or around a point.
3. That is enough. `query_layer`, connected apps, the area tools and the layer switch of basic search all read the catalog. Fields, units and ranges are found from the rows.
4. Only if needed: an everyday name in `lookup.py`; a field worked out from the others in `computed.py`; a stable ID in `fields.py`. Without a stable ID things are compared by their position and name, which is weaker.
5. Add a test with recorded rows to `tests/`, and the layer's main fields to `LAYERS` in `map_tools.py` only if people will often ask for it.

## Adding an action

- **A question the server answers:** write a closed Pydantic input and an async function in `capabilities.py` under `@capability(...)`. It is then listed for, and callable from, every surface you name.
- **Something the map does that no tool can:** add it to `TOOLS` in `map_tools.py` and to `TOOLS` in `map-tools.js`. It must put an undo entry in `workspace.journal` and say what really happened. Check first that `run_code` cannot do it already.
- **A function the page already has:** add it to `ACTIONS` in `map_tools.py` with its arguments and to `ACTIONS` in `map-control.js`. The dispatcher refuses any argument the list does not name.
- **A button or setting:** give it a name in `control-catalog.js`.

The registry refuses to start with a duplicate name or an input that accepts unknown arguments.

## Limits

- One search holds up to 25,000 drawn rows, 100 listed rows, 12 areas and 10 filters. The total count always covers the whole snapshot.
- A command has at most 8 tool calls. The limits of a visual are above.
- Kept results and links live in the server's memory for about ten minutes. A restart ends them, and any connection.
- The tools see what the source sent, which can be partial, late or regional. The answer says so.
- The country of an aircraft is where it is registered, as OpenSky reports it. A plane only the local receivers see has none, and is counted as not reporting it.

## Checking it

| Command | What it proves |
|---|---|
| `uv run pytest -q` | Outlines against a second method, searches, the search box, sharing and MCP, all offline |
| `node --import ./tests/js/setup.mjs --test 'tests/js/*.test.mjs'` | Arguments, the camera rule, what code gets and may use, results, parallel work and undo |
| `scripts/smoke.py --only mcp_pill the_chat connected_app two_countries strongest_two satellites_mean wrong_requests search_finds` | The same in a real browser, with fixed data (`scripts/fixed_globe.py`) |
| `uv run python scripts/mcp_check.py` | A real MCP client over stdio and HTTP, with live data |
| `scripts/smoke.py --only prompt_works_without` | The copied prompt, followed with terminal commands only, draws on the map |
| `scripts/smoke.py --only a_job_goes a_drawing_moves_the_view` | A whole job from the words to the answer; a drawing that moves the view only after a press, handles that hold the globe, ships and satellites as 3D models |
| `uv run pytest -q tests/test_stress_fixes.py tests/test_live_routes.py` | A map lost in the middle of a command, slow pages waited for, one command over several trips, gates that cost no extra round |
| `uv run pytest -q tests/test_mcp_*.py` | The MCP server under attack, offline: every tool with hostile, wrong and huge arguments against a fake globe and the real app; raw and broken JSON-RPC over HTTP and stdio; only this computer and no web page may connect; every way Panopta and its upstreams can fail, and that a failure is never reported as none found; hundreds of calls at once; and pairing with an open map end to end (codes, guessing, expiry, a closed tab, a slow map, repeated requests) |
| `uv run pytest -q tests/test_talk.py` | The chat, offline: no question lost or taken twice, Stop, a reload, an app that stops waiting |
| `uv run python scripts/source_health.py` | Which sources answer right now; writes [SOURCE-HEALTH.md](SOURCE-HEALTH.md) |
