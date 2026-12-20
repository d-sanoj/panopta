# Assistant workspace

How a request typed in Ask, spoken, or sent by another AI app becomes something on the globe, and what happens when
there is no AI at all.

## Three ways in, one engine

```mermaid
flowchart TB
  subgraph A["Ask and voice: a model is ready"]
    R[Request] --> M["Local model, or a cloud model you chose"]
    M <-->|"tool calls, and what really came back"| LOOP["The loop: agent.js"]
  end
  subgraph B["Another AI app"]
    C[MCP client] --> S["MCP server: app/mcp_server.py"]
  end
  subgraph N["No model is ready"]
    T[Typed text] --> L["Basic search: places, one layer on or off"]
  end
  LOOP --> D["The tools: agent-tools.js"]
  S -->|questions about data| Q["Registry: app/services/capabilities.py"]
  S -->|the same tool calls, for a map you shared| P["Paired tab: live.py, live.js"] --> D
  D --> Q
  Q --> W["One search: workspace.py, scopes.py"]
  D --> V["Globe: globe-results.js, canvas.js"]
  D --> K["Sealed worker for the model's own code"] --> D
  L --> X["Place index, layer switch"]
```

- **Ask works with the MCP server stopped.** They are two doors to the same handlers, not a chain.
- **An MCP client works with no model in Panopta.** Connecting one does not turn basic search into an assistant.
- **Basic search cannot reach the engine.** It is given a place finder and a layer switch and nothing else.

## What you can do, in short

| You have | Type | You get |
|---|---|---|
| No AI | `Osaka`, `Texas`, `turn on volcanoes`, `turn off radar` | The place, or that one layer switched |
| No AI | anything else | "This needs an AI assistant…", your words kept, nothing changed |
| Local or cloud AI | `Show flights in India and Japan only` | Both countries together, drawn once, with a count for each |
| | `Make the flights in India green and those in Japan blue` | A color for each group |
| | `Show me satellites over the USA` | Every satellite there, from all nine lists |
| | `Mark the top two earthquakes` | Two numbered, labelled marks. Your view stays where it is |
| | `Draw an arrow from Hyderabad to London`, `Put a volcano symbol on the five tallest volcanoes` | Any line, shape, symbol, column or picture, also ones the app does not have |
| | `Compare them in a chart` | A chart in the conversation |
| | `Take me there`, `Undo`, `Clear your marks` | The view moves only for words like these; one step back; a clean map |
| | `Aircraft above 30,000 feet and either faster than 500 knots or operated by Emirates` | "And" and "or" as written |
| | `Aircraft over Texas except within 50 km of Dallas` | One area without another |
| | `Flights between India and Japan` | The route, not everything over both countries |
| Another AI app | ask it in its own window | It searches the same data, and changes your map only after you give it a code |

To turn AI on, open Ask and choose the local model (no key, nothing leaves the computer) or a cloud model whose key you
added. Panopta never moves from local to cloud by itself.

## From a request to the globe

Nothing in the app reads the request: no word list, no routing, no plan format. The model gets the request, what is on the
map, and a way of working (`PROMPT` in `app/services/agent.py`), and then works in a loop.

| Step | Where | What happens |
|---|---|---|
| 1. Think | `POST /api/v1/assistant/turn`, `agent.py` | The chosen model answers with words, tool calls or both. One reply each time; the server keeps nothing. |
| 2. Act | `agent-tools.js` | The page carries the calls out on the open map and says what really happened: counts, ids, what is missing, what failed and what would work. |
| 3. Look | `agent.js` | That goes back to the model, which goes on: another layer, other words, its own code. The loop ends when it has nothing left to call (at most 24 rounds, 12 for a local model, or four minutes). |
| 4. Answer | `assistant.js` | The model's answer, the steps it took, the sources, and a list of everything it drew. |

### The tools

| Tool | What it does |
|---|---|
| `look_at_map`, `find_capability`, `describe_layer` | What is on the map; everything Panopta has, by meaning; a layer's fields and ranges |
| `query_data`, `read_rows` | Search, count, filter, rank and group (also by country). Never changes the map |
| `show_results` | Exactly the rows found, as their own icons, with a color if asked. The exact ids drawn are compared with the ids found |
| `draw` | Markers, words, lines, arrows, borders, circles, columns, pictures and the model's own SVG symbols (`canvas.js`) |
| `show_figure` | A chart or a diagram in the conversation |
| `run_code` | The model's own JavaScript, for what the other tools do not do |
| `move_camera`, `follow` | The view, only when the person asked |
| `set_layer`, `use_capability`, `remove` | Whole layers, every named action and control, and taking things back |

The schemas are sent to the page as well (`GET /assistant/tools`), so what the model was told and what is accepted are the same.

### The camera belongs to the person

Finding, showing and marking never move the view. `move_camera` names the person's own words that ask for it. Those words
must be in the request, and the model is asked once more, with nothing else in front of it, whether they ask for the view to
move. Actions that would fly somewhere to show their answer, such as weather or a satellite pass, stay put unless the person
asked to go there.

### Marks anyone can read

Every mark has a light and a dark outline, so it stands out on snow, sea and night. A few marks are at least 28 pixels
across. Kinds differ in shape as well as color, the colors come from a palette made for color-blind readers, and the number on
a marker is black or white, whichever reads better. Labels sit on dark plates and never cover each other. Each drawing is also
a list in the conversation, with its meaning and a button for each named thing, so the keyboard and a screen reader reach all
of it. Pulsing stops after a few seconds and is off when the system asks for reduced motion.

### The model's own code

`run_code` runs in a Web Worker served from `/assistant/sandbox.js` with a policy that blocks every request and import. The
code has no page, storage, cookies or network. It reaches the map only by calling the tools above, which check every argument
as usual. It can paint a picture on a canvas of its own and use it as a marker. A loop without end is stopped after ten
seconds. Voice and connected apps do not get this tool.

### Memory

The page keeps the last questions and answers, the results (r1, r2, …) and the drawings (d1, …); they are gone when the page
closes. A result holds all its rows here, and the model sees the count and the first ten, so 16,000 satellites cost no more to
talk about than two earthquakes. When one request grows long, its oldest tool results are shortened first and keep their ids.

### Small local models

The local model has 16,000 tokens of room and less judgment, so it gets these helps:

- Before it starts it is told the closest things Panopta has to the request, best first: places, layers, actions, controls and tools in one list (`closest` in `agent-tools.js`).
- Before its answer counts, it is shown what it really did ("Changed on the map: nothing"), so "I have marked them" without a mark sends it back to work. If it still did nothing, the person is told so instead of reading its claim.
- A call it writes as words ("remove everything") is run as that call.
- When it switched a whole layer on but was asked for a part, it is asked which of the two was meant.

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

### What "it" and "those" mean

The map state tells the model the ids of the latest results and drawings, what is selected, followed and under the pointer.
It works out which one "it" or "the second one" is. Something the person clicked gets an id like any other result.

## Without an AI

`app/services/basic.py` and `basic.js` are an allowlist, not a small assistant. They can find a place by its name and
switch one named layer on or off. Anything else gets one notice and no action, and is not sent anywhere. If a model becomes
ready later, the refused text is not run by itself.

The limit is in the code, not only on screen: `createBasic` receives two functions, and the server route
`GET /basic/search` reads the place index and the layer list only. Text that claims to come from an AI, a forged step or a
made-up header changes nothing, because no such input exists there. Every button and panel works as before.

## What each way in may do

| | Basic search | Ask and voice | MCP, no map shared | MCP, map shared |
|---|---|---|---|---|
| Find a place, switch a layer | yes | yes | find only | yes |
| Search, count, rank, group, compare | no | yes | yes | yes |
| Several areas, "and / or / not" | no | yes | yes | yes |
| Draw, color, follow, highlight, undo | no | yes | no: a link instead | yes, with a receipt |
| The app's own buttons and settings | by hand | yes | no | no |
| Pins on every open globe | no | no | yes, with the token if one is set | yes, with the token if one is set |
| Code the model writes, in the sealed worker | no | Ask only | no | no |
| Open any address, press any element | no | no | no | no |
| Needs | nothing | a ready model | the app running | a code from the person at the map |

`GET /api/v1/capabilities?surface=chat|voice|mcp|app` lists everything with its inputs, effect, permission and how the
result is verified, and, for what is not possible, why. `GET /api/v1/capabilities/layers` says the same for every layer.

## Connecting another AI app (MCP)

```sh
uv run python -m app.mcp_server               # a client starts it and talks over stdin and stdout
uv run python -m app.mcp_server --http 4174   # http://127.0.0.1:4174/mcp, this computer only
```

For Claude Code: `claude mcp add panopta -- uv run --directory /path/to/panopta python -m app.mcp_server`. Panopta itself
must be running. Both forms offer the same 59 tools. The HTTP form listens on loopback and refuses other host names and web
pages. Unknown arguments are refused, and a failure carries its reason.

There are three different things an app can do:

1. **Ask about data.** `query_layer` is the main tool; `areas` takes several places at once. Its `result_id` goes into
   `within` for a follow-up. An empty answer means "none" only when `coverage.complete` is true.
2. **Make a link.** `select_region`, `select_radius`, `select_areas` and `show_in_panopta` return a link. Nothing is
   displayed until someone opens it.
3. **Change a map that is open**, after you allow it:
   1. In Ask, press **Connect another AI app**. This needs no model. You get a code that works once, within five minutes.
   2. Give the code to the app. It calls `connect_globe`, which tells it how to work and lists the tools, then `control_globe` with up to eight tool calls.
   3. Each command shows in Ask as "From a connected app". The app gets back what each call did.
   4. Press Stop, close the tab, or wait half an hour to end it.

A shared map accepts the listed tools only. The permission is the handle that came from your code. Nothing an app says
about itself counts, a command sent twice runs once, and if you ask for something while it works, your request wins.

## Adding a dataset

1. Write the feed in `app/services/feeds/` with the shared `FeedClient`, and raise `FeedError` when the source fails.
2. Register the layer in `app/services/feeds/catalog.py` (or in `app/services/library.py`): its ID, name, sources, how often it refreshes, and whether it is read worldwide or around a point.
3. That is enough. `query_layer`, Ask, voice, MCP, the area tools and the layer switch of basic search all read the catalog. Fields, units and ranges are found from the rows.
4. Only if needed: an everyday name in `lookup.py`; a field worked out from the others in `computed.py`; a stable ID in `fields.py`. Without a stable ID things are compared by their position and name, which is weaker.
5. Add a test with recorded rows to `tests/`, and the layer's main fields to `LAYERS` in `agent.py` only if people will often ask for it, because every line costs the small local model some attention.

## Adding an action

- **A question the server answers:** write a closed Pydantic input and an async function in `capabilities.py` under `@capability(...)`. It is then listed for, and callable from, every surface you name.
- **Something the map does that no tool can:** add it to `TOOLS` in `agent.py` and to `TOOLS` in `agent-tools.js`. Ask, voice and connected apps then all have it. It must put an undo entry in `workspace.journal` and say what really happened. Check first that `draw` or `run_code` cannot do it already: every tool costs the small model some attention.
- **A function the page already has:** add it to `TOOLS` in `feeds/premium.py` with its arguments and to `ACTIONS` in `assistant.js`. The dispatcher refuses any argument the list does not name.
- **A button or setting:** give it a name in `control-catalog.js`.

The registry refuses to start with a duplicate name or an input that accepts unknown arguments.

## What was replaced

| Before | Now |
|---|---|
| One typed plan per request, checked against the words by rules (`planner.py`, `grounding.py`, `plan-runner.js`) | Removed. The model works in a loop with tools and sees what each one did. |
| One place per search, so "India and Japan" became two searches and the second replaced the first | One search over several areas, drawn once, with a group for each |
| The page searched through `/layers/{id}/query`, MCP through the registry | Both use `capabilities/query_layer`. The old route stays for the app's own area tools and answers the same way. |
| Voice sent actions of its own | Voice calls the same tools |
| Without an AI, Ask gave a plain refusal | Basic search: places and one layer switch |
| "Share this map" needed a model to hear it | A button, "Connect another AI app" |
| Saved queries, watches and `app.data` | Removed. Saved links, undo and the area tools stay. |
| `near Texas` without a distance meant inside Texas | Within 50 km of it, and the answer says so |

Links made by `select_region`, `select_radius` and `show_in_panopta` keep working. MCP tools kept their names and
arguments; `select_areas` is new.

## Limits

- One search holds up to 5,000 drawn rows, 100 listed rows, 12 areas and 10 filters. The total count always covers the whole snapshot.
- A command from another app has at most 8 tool calls. One drawing has at most 400 marks, and a mark can stand on every row of a result.
- A free Gemini key allows 15 requests a minute, and one question can take five or more. Ask then says so, waits and goes on.
- Kept results and links live in the server's memory for about ten minutes. A restart ends them.
- The engine sees what the source sent, which can be partial, late or regional. The answer says so.
- The country of an aircraft is where it is registered, as OpenSky reports it. A plane only the local receivers see has none, and is counted as not reporting it.
- A small local model can still misread a request, pick a narrower layer or describe more than it did. Gemini or OpenAI do clearly better on anything with several parts.

## Checking it

| Command | What it proves |
|---|---|
| `uv run pytest -q` | Outlines against a second method, searches, the model turn for each provider, basic search, sharing and MCP, all offline |
| `node --import ./tests/js/setup.mjs --test 'tests/js/*.test.mjs'` | The loop, memory, arguments, the camera rule, marks, the sandbox's keeper, results, colors and undo |
| `scripts/smoke.py --only two_countries without_ai connected_app sealed_off strongest_two satellites_mean assistant_` | The same in a real browser, with a scripted model and fixed data |
| `uv run python scripts/mcp_check.py` | A real MCP client over stdio and HTTP, with live data |
| `uv run --with playwright==1.58.0 python scripts/assistant_eval.py` | The real model, several times over, on a fixed world with known answers (`scripts/fixed_globe.py`). `--live` uses live feeds, `--held-out` asks things the assistant was never adjusted to. |
| `uv run python scripts/source_health.py` | Which sources answer right now; writes [SOURCE-HEALTH.md](SOURCE-HEALTH.md) |

Judge the model by the held-out requests: the regular cases have all been used to improve it. When it goes wrong, first look
at what the tool told it. A clearer answer from a tool helps every model and every request; another sentence in the
instructions helps one case and can spoil another.
