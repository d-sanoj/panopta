# Panopta branch review

> **Archived December 22, 2026.** A review of commit 49314ce from December 18. Much of what it describes has changed:
> the AI Director it recommends keeping (`agent-director.js`) was replaced by the assistant rebuild on December 19,
> and the Director panel, Stories, the guided tours and the TV layers were removed on December 22. Read it as history.
> The current state is in `docs/HANDOFF.md`; the source inventory beside it (`source-audit-49314ce.csv`) is from
> the same day.

Reviewed 18 December 2026 • duetedits_feature • 49314ce • working tree initially clean

**First priority — make map actions verifiable.** The globe, feeds and local model are already capable of useful work. In the most important test the assistant made four plausible claims while failing the requested outcome four times. Fix the contract between the assistant and the globe before increasing model size or adding more controls.

[Full source inventory](source-audit-49314ce.csv) covers 293 catalog entries, their access requirements and the result of each attempted probe. This review covers the checked-out snapshot. No main ref was present locally. It is a system review with targeted execution, not a line-by-line audit or a comparison against main.

## 1. What happened in a real conversation

Fresh Chromium session, local qwen3:4b-instruct, one continuous conversation, no scripted replies. Evidence comes from lastRun calls, returned notes and an independent calculation on the USGS weekly feed. Times are individual observations. Repeat runs may differ.

| Request | What happened | Required behavior |
|---|---|---|
| Mark the strongest earthquake within 500 km of Tokyo in the past week. | 14.1 s. Reported M7.1 east of Hokkaido at 44.0264, 147.6085, well outside the circle. Trace ended with a layer read. No separate marker confirmed. | Using Tokyo at 35.68, 139.69, great-circle filtering then descending magnitude gave M4.8, 211 km SSE of Tateyama, us7000u63r. Mark that epicenter and retain its ID. |
| Fly to it. | 3.7 s. The tool targeted a landmark called Four Seasons of East Hokkaido — Spring on Midou Suji Street. The answer still claimed the requested quake. | Use the stored event coordinates directly. Confirm the camera reached the target. |
| Draw its USGS ShakeMap intensity contours. | 2.3 s. The only control used was “Show the sea floor in 3D”. The answer claimed contours were drawn. | The actual detail request for us7000u63r returned no published contours. Preserve the marker and explain the absence. |
| Highlight only satellite NORAD 25544. | 2.8 s. The app reported zero matches and everything dimmed. The answer claimed success. | Resolve the exact ID, load the appropriate group, verify one highlighted entity or leave the scene unchanged. |

Positive control for the third step — the same detail loader returned six contour features for us7000u727. Those belong to a different event. Never substitute a nearby or stronger quake just because it has a map.

### Why the errors look like success

- In app/views/static/earth/agent-director.js, createDirector accepts plain replies and returned strings as successful when no call was flagged failed. A successful unrelated control passes. The next round usually receives the script return value without independent evidence of the resulting scene.
- agent-runner.js treats only explicit ok=false or an exception as failure. assistant.js around 1112 returns the zero-match warning as a string. Its action dispatcher around 1202 also converts an absent return into success. Changing the wording of a prompt cannot guarantee correctness here.
- assistant.js around 1156 removes underscore fields, including the USGS observation ID. The context around 1006 includes selected facts, titles and recent results. code_agent.py takes six history messages. A title or previous sentence is a poor foreign key. The finder scratchpad and analyst.last help narrow sets but do not give every tool one shared target.
- app.features reads the first 300 loaded rows by default and at most 5,000. The quake sample had 443 rows, flights 12,239 and active fires 10,816. A script computing a maximum or count on a prefix can silently produce the wrong result. The trace does not establish which specific calculation caused the Tokyo error.
- info.js around 244 owns the observation graphic and removes it on panel cleanup. Drawing errors are swallowed around 290. Opening a different card can remove the user's evidence. A persistent assistant overlay needs its own lifetime.

## 2. Source health

The default catalog had 212 data layers, 33 tile layers and 48 references. Mode changes with configuration. A reference can be an access notice, a link or a disabled loader. It does not establish an outage. Probes exercised 24 distinct catalog entries through Python adapters, including three opt-in loaders called directly with flags unchanged. Local queries used a Dallas-area center where applicable. 22 returned rows including one report link. Two failed. The remaining 269 are explicitly unverified. Counts show what parsed, not completeness, freshness, playable media or rendered tile health.

| Priority | Source | Evidence and fix |
|---|---|---|
| High | GDELT mapped news | expanded.py 78–105 received HTTP 200 for lastupdate.txt then 404 for 20261218201500.export.CSV.zip, reproduced on retry. Treat as an unavailable batch. Try at most two prior 15-minute slots, share archive parsing and cache with world.py conflicts, show actual batch UTC and mark fallback stale. The conflicts layer has separate recovery and was not tested live. |
| High | Pilot reports | aviation_hazards.py 155 sends format=json and age=2. AWC returned 400 requiring a bounding box or station and distance. Adding bbox=25,-125,49,-67 returned HTTP 200 and 400 rows. Use a bounded regional query, disclose limits and coverage, handle 204, validate icing and turbulence fields, then test before changing the default. This box excludes much of North America. |
| Medium | GloTEC | Direct opt-in loader parsed 1,296 points. Check timestamp ordering, changed schemas, empty index and stale files across multiple refreshes before enabling. |
| Medium | NOAA smoke | Direct opt-in loader parsed 16 polygons. Keep the licensing review open. disasters.py 309 tries older days when reads fail but returns immediately after parsing. Test HTML with HTTP 200, valid empty days and malformed geometry separately. |
| Medium | India earthquake reports | One report entry. Do not count it as a seismic event or use it for spatial statistics. |
| Medium | Aircraft and satellites | The flight loader reported a roughly 20-minute anonymous OpenSky refresh with movement between updates. Satellite positions are computed. Expose observation time, prediction time and source age separately. A drawn moving dot alone cannot substantiate a live location claim. |

Other positive probes include USGS, EMSC, GeoNet, Japan via P2PQuake, NASA EONET, ISS, CelesTrak, weather, air quality, Baltic AIS, NWS, GDACS, tsunami messages, launches, river gauges, aurora, FIRMS and buoys. See the CSV for counts. No paid services, private keys or hardware were required. No claim is made about every camera stream, tile server, key or region.

**Operational improvement.** Record health on ordinary FeedClient refreshes. Track last attempt, last valid observation, latency, status class, count, coverage, truncation, fallback and next retry. Distinguish disabled, restricted, valid empty, stale, rate limited, bad schema and unavailable. Keep a per-provider backoff with Retry-After, small jitter and a cap. A failed cold request currently has no previous snapshot to reuse in http.py 62–93. Avoid retrying it for every visitor. Store sanitized reason codes, never request URLs containing keys. Reuse real traffic first and run opt-in low-frequency checks for idle feeds separately from startup. Test tiles by decoding a known in-bounds tile and media by validating metadata and playback separately.

## 3. Build a shared assistant layer

Keep the AI-first Director, current worker isolation, local Ollama path, FeedClient, finder, analyst, layer pinning and control permissions. Introduce a session-owned collection of targets, sets and drawings. The model interprets the request and chooses actions. Deterministic code owns calculations, identity, scene changes and their verification. No phrase router is needed.

### A. One capability registry

Generate model descriptions, argument validation and test coverage from the same definitions. Each layer advertises its supported operations, identity fields, units, geometry, scope, time coverage, freshness and access. Use a common interface with specialized adapters.

| Family | Operations and limits |
|---|---|
| Event points | Query radius, region, time and numeric fields, rank, mark, inspect, fetch a related product, compare snapshots. |
| Moving objects | Resolve ID, isolate, highlight, track, follow, show history when available, stop, restore. |
| Lines and polygons | Intersect, measure, outline, filter, fit camera, label and compare. Keep source and derived geometry separate. |
| Raster and time layers | Set extent, timestamp, opacity, compare and sample only when supported. A colored tile does not imply a numeric measurement. |
| Cameras, media and reference entries | Discover coverage, open an available item or explain access. Keep files, keys, device permissions and consent with the user. |

Prefer domain actions over DOM operations. Keep app.use for real UI settings. docs/CONTROLS.md measures declared mappings and predates portions of the Operator. Generate a capability matrix with direct, operator-only, tested, unavailable and human-only columns. Require a positive and failure test before labeling an action reliable.

### B. Give every result an identity

Proposed session records, stored in browser memory by default, with bounded expiry for large result sets.

- Target — opaque handle, source, layer, native ID, coordinates or geometry reference, observed UTC, revision, provenance and freshness. Expose safe identity fields explicitly in flat(). Keep private metadata hidden.
- Set — query, coverage, total examined, total matched, returned count, sort, completeness and stable member handles. Ranking runs before result clipping. Use finder for off-layer data and analyst for loaded data with explicit scope.
- Focus — current target, previous target, current set and named groups. Update after verified selection. Preserve a quake when a satellite becomes current so “back to the earthquake” still works. Ask for clarification when two events genuinely fit.
- Overlay — owner run, target, style, legend, source revision, geometry reference and inverse operation. Independent of card lifetime. Support hide, clear, undo and optional explicit save to a scene.

Use USGS event ID, NORAD catalog ID, and ICAO24 plus observation time or flight segment for aircraft. A callsign can recur. Deduplicate the ISS across groups. Resolve refreshed objects by ID, retain a clearly stale last-known point on signal loss and never silently switch tracks.

### C. Plan, execute, observe and repair

1. The local model emits a compact plan with typed arguments, dependencies and observable outcomes. The plan can be expressed through the existing sandbox API. Store the plan and tool receipts for debugging.
2. Validate units, dates, layer capability, permissions and budgets. Resolve ambiguous entities before mutating the globe. Read independent feeds concurrently with a small limit. Serialize conflicting camera and layer writes.
3. Execute through one dispatcher. Require a structured result with status, target, changed IDs, observed counts, source time, evidence and undo handle. Suggested statuses are succeeded, partial, empty, unavailable, ambiguous, cancelled and failed.
4. Compare the requested outcome with actual state after the render or camera completion event. Verify a marker exists for the intended ID, the camera contains that target, or the exact set of highlighted IDs matches. A control click is insufficient evidence of a contour.
5. Retry only the failed dependency when a meaningful alternative exists. Preserve successful work. Stop on cancellation, ambiguity, unavailable products or budget exhaustion. Pass the actual receipt to the model. Render critical facts and action status directly from receipts.
6. Offer a short visible trace of actions, evidence, sources, failures and undo. Keep speculative reasoning out of the UI. Answer questions without mutating unrelated layers.

Begin with the current five-round ceiling, plus a whole-task deadline, maximum call count and data budget. agent-runner.js terminates the worker at 25 seconds but a dispatched browser handler can continue. Pass AbortSignal and run revision to fetches, camera operations and drawing commits. Discard late writes and wait for outstanding mutations before success. Undo only the run's changes, preserving later manual edits.

### D. The exact workflows to ship

**Earthquake.** Resolve Tokyo once, use an explicit UTC window, query the weekly M2.5+ snapshot, apply spherical distance, rank by magnitude with a deterministic tie-break, then pin the winner. Show distance, magnitude, time and coverage. For requests outside the weekly feed use a bounded USGS event query with pagination and completeness flags. Never turn “no match in this feed” into “no earthquake occurred.”

“Fly there” resolves the same handle without a geocoder. “Mark the boundary” defaults to labeled available shaking contours with an explanation of what they represent. A shaking intensity line, a fault rupture and a user-defined distance ring answer different questions. Ask which is intended when it changes the analysis. Reuse observations.py 348–368 and the observations endpoint through getJSON. Validate nonempty line geometry, intensity attributes and revisions. Preserve open lines and flag the existing 180-feature cap. Never close lines into invented impact polygons. If absent, offer an explicitly labeled distance ring only on request.

**Satellite.** Resolve NORAD 25544, retrieve the ISS layer if needed, wait for data readiness and bind the exact ID. Highlight keeps context. Isolate hides other satellites within the requested scope. Follow changes the camera only on request. Reapply the ID predicate on refresh using layers.js pin/keep or a separate visibility mask. Assert exactly one logical match, then restore previous filters on undo.

**Aircraft.** Resolve a callsign to candidate ICAO24 records with timestamps and locations. Disambiguate if needed. Highlight the chosen aircraft across flight feeds, maintain the binding during refresh, and report stale or lost contact. Never follow a similar callsign by substring. Verify with two near-identical callsigns and a disappearing track.

**Cross-layer example.** “Find the strongest quake near Tokyo, mark it, show airports within 100 km, highlight aircraft near those airports and fly back to the quake.” Keep the quake handle, derive the airport set, spatially join bounded flight positions, deduplicate aircraft, and fit the requested target. If aircraft data fails, keep the quake and airports. Report the missing step and its time coverage. Proximity alone establishes no operational disruption.

## 4. Performance, reliability and maintenance

| Order | Finding | Recommended change and measurement |
|---|---|---|
| 1 | Local AI cold latency | Real smoke commands took 15.2 s then 1.3 and 1.4 s. Measure model load, prompt evaluation, generation, feed wait and render separately. Keep the stable prefix reusable. Compare the full catalog against a compact index with on-demand schemas using the same prompts. Measure correctness and p50/p95 over repeated cold and warm runs. |
| 2 | Large arrays cross the worker boundary | Push predicates, top-k, counts and spatial joins into indexed application code. Return handles and small samples. Cache by snapshot revision. Measure bytes cloned and main-thread stalls on flights and fires. |
| 3 | Local context pressure | code_agent.py sets 16,384 context tokens. local_assistant.py starts Ollama with an 8,192 environment default. Check effective per-request context and truncation before changing either. Reserve room for receipts. Compare 4B and 8B on identical frozen scenes after tool fixes. |
| 4 | Rendering | docs/PERFORMANCE.md is an older baseline. Re-run scripts/perf.py on identical scenes before and after changes. Profile relief decoding, horizon culling, label density, overlay redraws and heap after clear. Keep request-on-demand rendering and avoid a permanent animation loop for static highlights. |
| 5 | Feed memory and recovery | http.py already coalesces requests, caps 64 inflight refreshes and 400 cache entries. Add byte estimates and per-host concurrency before increasing limits. Bound decompressed GDELT archives in world.py as expanded.py does. Identify partial batches explicitly. |
| 6 | Background errors | pytest finished green but logged an unhandled _gbfs_build simulated timeout in feeds/more.py. Observe task exceptions, retain valid cached data and test shutdown and retry. Six Rasterio fixture warnings are separate. |
| 7 | Documentation drift | HANDOFF still describes both removed tool routes and the active Director, and estimates about 160 layers. Regenerate counts and mark historical sections. Keep source health dated separately from feature availability. |

## 5. Delivery sequence and release gates

1. **Truthful results first.** Fix zero-match mutations and typed failure propagation. Add outcome checks to the Director. Repair pilot reports, GDELT and the GBFS task independently. Gate on no false success for zero matches, wrong controls, timeout or malformed output.
2. **Earthquake vertical slice.** Implement shared handles, bounded spatial ranking, persistent marker, verified flight, ShakeMap adapter and undo. Freeze a positive and a missing-product event. Replay the Tokyo conversation with the strongest candidate after row 300 and a larger out-of-radius decoy.
3. **Moving targets.** Add NORAD and ICAO24 adapters. Test duplicate layers, stale updates, two refreshes, lost contact, manual camera interruption and undo. Verify both the selected ID and visible count.
4. **Generalize across layers.** Add capability adapters by family, dependency planning, cancellation and partial recovery. Test mixed raster, vector and media workflows, permission refusals and untrusted feed text. Treat feed content as data only.
5. **Optimize against a benchmark.** Use deterministic mocked tests for every merge and a separate opt-in local-model suite. Score exact target, distance, visible state, truthful failure, unwanted changes, latency and memory. Proposed release gates are 100% deterministic scenarios, zero false success on negative fixtures, and at least 95% end-to-end completion on a versioned representative local-model suite. Publish failures alongside aggregate scores.

## Verification scope

- App import and browser-module syntax checked. Python suite passed 2,497 tests in 119.43 s. JS suite passed 198.
- Three targeted smoke checks passed — scripted grounded workflow, sandbox isolation and real-model misspellings. The four-turn scenario above was additional and failed semantically. Smoke success alone misses those errors.
- Live probes used the shared FeedClient and public loaders without loading the owner's environment file. Two individual USGS detail checks and the bounded pilot retry supplemented the 24 entries.
- Full smoke, performance comparison, extended uptime, all individual media streams, private integrations, hardware and every geographic region were outside the executed checks. No runtime changes made.
