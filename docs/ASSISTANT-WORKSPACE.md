# Assistant workspace

How a request in the Assistant, in voice or from another app becomes something on the globe, and how to check it.

## From a request to the globe

| Step | Where | What happens |
|---|---|---|
| 1. Understand | `app/services/planner.py`, `POST /api/v1/assistant/plan` | The chosen model reads the request and a short note of what is on the map, and writes a typed plan (`app/models/plan.py`). Nothing reads the request before the model does. |
| 2. Check | `app/services/grounding.py` | Every number, place, order, time and "keep both" in the plan must be in the person's words, and every number in the request must be used. A plan that adds or drops something goes back to the model with the reason, at most three times. After that the assistant says what it was unsure of and changes nothing. Data that no word of the request names is questioned once (it may be another word or language), and a part of the request that no step covers is handed back by name. |
| 3. Settle | `planner.prepare`, `lookup.py`, `geography.py`, `fields.py` | Code turns names into exact layers, controls, outlines, fields and kilometres. |
| 4. Search | `app/services/workspace.py`, `POST /api/v1/layers/{id}/query` | The whole snapshot is filtered, then ranked, then limited. The answer keeps examined, matched, rankable and returned apart, and says whether the source covers the area. |
| 5. Draw | `plan-runner.js` | Only the matching rows are put on the globe, then counted there. The whole layer is never switched on to find them. Each change can be undone. |
| 6. Report | `plan-text.js` | The answer is written by code from what happened, not by the model. |

A plan step named `script` is for work no typed step covers. It goes to the Director, which lets the model write code for the sandbox (described from "Calling the workspace" on).

The model sees names and counts, never coordinates or outlines, and its private reasoning is neither asked for nor kept. The Plan disclosure under an answer shows the steps that ran.

### Places

- A country, state or other area in `app/data/boundaries.json.gz` is its real outline, with holes and detached parts. "Over Texas" never becomes a circle.
- "Within 150 km of Dallas" is a distance on the Earth's surface. "Near Tokyo" without a distance uses 50 km, and the answer says so.
- "Within 200 km of Japan" is measured from the border, not from the middle.
- A land border ends at the shore. For earthquakes, ships and buoys the answer adds how many lie at sea beside it, without counting them in.
- Known limit: the outlines are about a kilometre exact and leave out very small islands, such as most of Lakshadweep.

### What "it" means

The last eight result groups stay in order for the session. "It" is the one thing in focus, "the second one" counts in the newest list, "those" is the whole list, and "the fastest of them" is searched among them. After a search that failed or found nothing, "it" means nothing until something new is found.

## One list of abilities

`app/services/capabilities.py` registers everything the app can be asked to do: name, inputs, limits, which surfaces may use it, whether it only reads, and, for what is not possible, why. Duplicate names and open-ended inputs are refused when the app starts.

- `GET /api/v1/capabilities?surface=chat|voice|mcp|app` lists them.
- `GET /api/v1/capabilities/layers` says for every layer in the catalog what can be done with it, or why nothing can.
- `POST /api/v1/capabilities/query_layer` is the search that chat, voice, MCP and the area tools share. `describe_layer`, `find_layers`, `locate_place` and `run_workflow` work the same way.

Voice models and other apps write a flatter form of the same steps (`MapStep`). They pass the same checks, except that there is no written request to compare them with.

Workflows run several searches as one request: `compare_areas`, `near_events` and `area_brief`. Searches that do not depend on each other run together, at most four at a time. A source that is down makes the result `partial`, and steps that needed it are skipped. The same `request_id` returns the same run.

## MCP

```sh
uv run python -m app.mcp_server               # a client starts it and talks over stdin and stdout
uv run python -m app.mcp_server --http 4174   # http://127.0.0.1:4174/mcp, this computer only
```

Both offer the same 58 tools. The HTTP form listens on loopback and refuses other host names and web pages. Unknown arguments are refused, and a failure carries its reason.

Start with `query_layer`. Its `result_id` goes into `within` for a follow-up. An empty answer means "none" only when `coverage.complete` is true.

### Letting another app control your map

A link from `show_in_panopta`, `select_region` or `select_radius` changes nothing until someone opens it. To change a map that is already open:

1. Ask the Assistant to "share this map". It answers with a code that works once, within five minutes.
2. Give the code to the other app. It calls `connect_globe`, then `control_globe` with typed steps.
3. Each command shows up in the Assistant as "From a connected app", and the other app gets back what really happened.
4. Say "stop sharing", close the tab, or wait half an hour to end it.

The other app can show and count data, fly, follow, highlight, undo, and clear the assistant's marks. It cannot run code, press the app's own controls or reach other tabs. If you ask something yourself while it is working, your request wins.

## Checking it

| Command | What it proves |
|---|---|
| `uv run pytest -q` | Outlines against a second method, searches, checks on plans, abilities, workflows, sharing and MCP, all offline |
| `scripts/smoke.py --only connected_app full_layer` | Sharing a map, exact results, no extra aircraft for even a frame, a source that is down, interruptions, clean-up |
| `uv run python scripts/mcp_check.py` | A real MCP client over stdio and HTTP, with live data |
| `uv run --with playwright==1.58.0 python scripts/assistant_eval.py` | The real model, several times over, on a fixed world with known answers (`scripts/fixed_globe.py`). `--live` uses live feeds, `--held-out` asks things the assistant was never adjusted to. |
| `uv run python scripts/source_health.py` | Which sources answer right now; writes [SOURCE-HEALTH.md](SOURCE-HEALTH.md) |

A model can still misread a request. The checks turn most of those into a question, not into a wrong map; the evaluation shows how often. Judge it by the held-out requests: the regular cases have all been used to improve it. After changing the guide in `planner.py`, run every case again, because a new example can change how the small local model reads something unrelated. Where a mistake must never happen, add a check in code instead of another sentence in the guide.

## The Director's data interface

The Director can call `app.data(options)` from the sandbox. No second model, service, browser permission or API key is required. The application's existing provider settings still apply. The model chooses the calls. Use the step list to inspect which calls actually ran. The code it ran is under "Plan and code" below the answer.

## Try it in Ask

- “Find the five fastest aircraft within 150 km of Dallas. Save the results as Fast.”
- “Highlight the first aircraft in Fast. Now follow it.”
- “Mark the three strongest earthquakes within 500 km of Tokyo. Draw a 20 km buffer around each.”
- “Find airports within 30 km of those points. Compare their airport codes with my previous group.”
- “Which sources have returned errors since this server started?”
- “Watch this group's count every two minutes. Stop watching it.”
- “Save this query workflow as Coast. Replay Coast. Forget Coast.”

These are prompts to try, not special phrases. Local models can choose the wrong tool or omit part of a request. The deterministic interface below makes individual operations testable without a model.

## Architecture and runtime

| Location | Responsibility |
|---|---|
| app/models/workspace.py | Pydantic input types, bounds and incompatible input checks |
| app/controllers/layers.py | POST /api/v1/layers/{layer_id}/query, sharing the existing layer reader, coverage check, cache and source status |
| app/services/workspace.py | Field discovery, predicates, time windows, point geometry tests, aggregation and bounded ranking in a worker thread |
| app/views/static/earth/workspace.js | Session selections, joins, Cesium graphics, track binding, source status and watches |
| app/views/static/earth/workspace-plans.js | Browser-local saved query chains and staged replay |
| agent-sandbox.js, agent-runner.js, agent-director.js | Worker calls, sequencing, cancellation and action receipts |
| app/services/code_agent.py | Local and optional cloud model instructions |

Catalog discovery reads layer metadata only. Reference entries report access requirements. Image layers expose view settings. Registered feature feeds, including library feeds, use their own existing loaders. The query engine evaluates the complete **provider snapshot**, which can itself be partial, delayed or geographically restricted. Inspect the source note, fetched_at, stale, examined, matched, returned, fields, skipped_nonpoints and source_center when present.

## Exact searches

“Find the five fastest aircraft within 150 km of Dallas” uses the same query as other ranked point searches. The camera frames the returned rows and the results panel shows their measurements and distances. Aircraft ground speed is measured in knots. The snapshot stays fixed until replaced or closed so extrapolation cannot move a match beyond the radius. Closing the results restores previously visible layers.

```js
return await app.data({ action: "find", layer: "flights", near: "Dallas", radius_km: 150,
  sort: "ground_speed_kt", order: "desc", limit: 5 });
```

Use `query` for a read without map changes. Use `nearby` for deliberately combined overlays. If a browser tab was open across a workspace upgrade, reload it once to load the matching page and sandbox.

## Calling the workspace

`app.nearby` runs two to five dependent steps. Each later step searches around the points returned by the preceding step. The original place is only used in step one. Later steps default to nearest first and a 50 km radius. No steps run after an empty result.

```js
return await app.nearby([
  { action: "mark", layer: "earthquakes", near: "Tokyo", radius_km: 500, sort: "magnitude", limit: 1 },
  { action: "mark", layer: "airports", radius_km: 200, limit: 3, color: "blue" }
]);
```

The examples are bodies for the existing sandbox. A query reads without toggling the layer. By default the layer ID is the group name. Reusing a name replaces that group's selection after a successful operation.

```js
const planes = await app.data({
  layer: "flights", group: "Fast", near: "Dallas", radius_km: 150,
  filters: [{ field: "barometric_altitude_ft", op: ">", value: 10000 }],
  sort: "ground_speed_kt", order: "desc", measure: "ground_speed_kt", limit: 5
});
if (!planes.items.length) return planes;
return await app.data({ action: "highlight", group: "Fast", index: 0 });
```

```js
const events = await app.data({
  action: "mark", layer: "earthquakes", group: "Events",
  near: "Tokyo", radius_km: 500, sort: "magnitude", limit: 3, labels: true
});
if (!events.ok) return events;
await app.data({ action: "buffer", group: "Events", buffer_km: 20 });
return await app.data({
  layer: "airports", group: "Nearby", around: "Events", radius_km: 30,
  sort: "distance_km", order: "asc", limit: 10
});
```

| Action | Inputs and effects |
|---|---|
| catalog, status | Search metadata by search and offset, or get the last observed health by layer. Unused means untested. |
| query | Supply layer, optionally select columns, filters, numeric sort, order, offset, limit, measure and group_by. Filter operators are =, !=, >, >=, <, <= and contains. Filters are combined with AND. Numeric ranking omits missing and nonnumeric values. |
| Geographic scope | Use near, lat and lon, around a group, radius_km, region or bbox in west/south/east/north order. Regions use polygons. Point predicates skip lines and areas. Local joins evaluate a single snapshot, normally centered on the first join point. |
| Time scope | Supply time_field with since or until as timezone-aware ISO timestamps. Filters only cover available rows. The meteor archive also supports day. |
| list, compare | Inspect session groups or compare group and other by a shared field or native identity. Comparisons use returned selections. |
| mark, highlight, isolate | Draw the returned selection. Optional color, labels and size. Single aircraft and satellites use native IDs for live isolation and default highlight. Custom graphics are fixed snapshots. Isolation is scoped to the target layer. |
| fly, follow | Use a single point or zero-based index. Fly uses the stored coordinate. Follow resolves the current aircraft or satellite by native ID and engages its existing camera mode. |
| contours, buffer | Draw published USGS intensity lines or explicitly requested distance buffers. A buffer is a user-selected distance, never an estimated damage extent. |
| view | Read layer settings or set visible, opacity or a supported style. Enabling a layer can start asynchronous loading. Inspect status for availability. |
| watch, stop | Refresh the query while the tab is visible and show count changes in the app. No background service. Previous graphics stay at the original time. |
| save, plans, replay, forget | Save the named group's query and its around dependencies under plan, list names, rerun or delete. Replay commits groups together only after all steps return fresh matches. |
| undo, clear | Undo the last workspace graphic or filter, or reset groups, watches and workspace graphics. New chat also resets session state. Regular view settings, camera modes and saved plans are separate. |

## Resource and privacy limits

- A query returns up to 100 results, 40 selected fields plus identity and location, and a bounded geometry payload. Use geometry=false for large outlines. Result sets and joins are bounded independently of aggregate counts.
- Up to 10 predicates, 20 join centers, 30 reported group counts, 12 session groups and 16 graphic edits. At most three active watches. The minimum interval is the greater of 30 seconds and the layer refresh period.
- A sandbox script allows 48 calls and a 25-second default timeout. Workspace operations run in order. Timeout aborts outstanding workspace requests. The server may complete a shared cache refresh for other viewers.
- Saved plans use the current browser's local storage and can include locations, field values and group names. Up to 12 plans, five query steps per chain and 32,000 serialized characters overall. Saving retains query settings only. Replaying obtains new observations. No scheduled execution after closing the tab.
- The assistant can inspect the current workspace through map context. When using an optional cloud model, context and returned data can be included in that model's requests.

## Regression checks

Run the Python and JS suites in AGENTS.md. The assistant_workspace smoke check uses deterministic feed fixtures and a real browser worker and globe. It verifies drawing, camera movement, proximity joins, saved replay, missing matches, watches, exact moving track identity, restoration and cleanup. The separate agent_understands_misspellings check requires a running local model.

## Saved map selections

| Tool | Example arguments | Result |
|---|---|---|
| `select_region` | `{"layer_id":"flights","region":"Texas"}` | Point observations inside the border, and a link to a map of them |
| `select_radius` | `{"layer_id":"flights","place":"Dallas","radius_km":150,"criteria":{"sort":"ground_speed_kt","order":"desc","limit":5}}` | Ranked points inside the distance |
| `read_selection` | `{"selection_id":"<returned ID>","offset":5,"limit":20}` | Another page of the saved snapshot |

The map selection endpoint stores a fixed snapshot in this server process for up to ten minutes. Anyone with the link can read it. Restarting the server or eviction under the 32-entry or 12 MB budget invalidates links. Open the returned view to load that selection into a browser workspace and frame it. This does not broadcast commands to other tabs. Closing the results restores the prior view's layers. Use a fresh query for updated data.

The MCP preview contains at most five rows. An unranked spatial map without an explicit limit retains up to 5,000 points within the 3 MB item budget. The total count still covers the full snapshot. Ranked queries and ordinary reads default to 20 rows with an explicit maximum of 100. The sandbox receives at most 100 records. For a follow-up on a large map, narrow the group or choose a zero-based index.
