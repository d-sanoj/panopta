# The job process for connected AI apps: what is built, what is next

Start here to continue this work. Read `AGENTS.md` first (the owner's rules), then this file. Branch: `duetedits_feature`.
Written December 25, 2026, after commit `8a775b3`; steps worked through the same day (uncommitted at the time of writing).

## The idea in short

Panopta runs no AI. A connected AI app (MCP, or curl) does the thinking. Panopta holds the process, runs the app's code in
closed browser sandboxes, and checks each step before the next one opens. How a drawing looks is free; the rules are strict.

```
person's words
  -> open_job   what kind of request is it, in the person's own words          gate 0
  -> question   subject, place, time, what a complete answer shows             gate 1
  -> plan       tasks, each with one agent and one tool                        gate 2
  -> queries    run_query (code) or a finding tool; results get a profile      gate 3
  -> design     which form suits this data                                     gate 4
  -> run_code   drawn, then measured by the map                                gate 5
  -> review     a critic looks at a fresh picture                              gate 6
  -> answer     every number must have a source                                gate 7
```

Lanes: **fast** (control, follow, outside), **short** (find: no drawing), **full** (show, compare, relate, explain). A change
to an earlier answer (refine) goes back into that job's lane and reuses its data. A drawing gets 3 rounds, a data task 3 tries;
after that the answer must say what is not right.

## Where things are

| Part | Files |
|---|---|
| Records of a job | `app/models/jobs.py` |
| Kinds of request and lanes | `app/services/intents.py` |
| Rules of every gate, the 36 forms | `app/services/rules.py` |
| Job engine, scratchpad, who may use which tool | `app/services/jobs.py` |
| Live connection and its routes | `app/services/live.py`, `app/controllers/capabilities.py` |
| Everyday words to layers, what a complete answer has | `app/services/meanings.py`, `meanings_data.json` |
| Texts the AI app reads (GUIDE, QUERY, CODE, BLOCKS), tool schemas | `app/services/map_tools.py` |
| Specialists' briefs, the critic included | `app/services/specialists.py` |
| MCP tools | `app/mcp_server.py` |
| Query engine | `app/views/static/earth/queries.js`, `query-sandbox.js`, `profile.js` |
| Drawing sandbox and the 36 blocks | `visual-sandbox.js`, `sandbox/*.js` (order in `sandbox/parts.json`) |
| Drawings on the globe, measuring, 3D models | `visuals.js`, `visual-check.js`, `visual-models.js`, `above-sea.js` |
| Tools as the page runs them | `map-tools.js`, `live.js`, `connect.js` |
| Everyday questions and their score | `tests/questions/questions.json`, `readings.json`, `scripts/score.py` (understanding), `scripts/score_live.py` (data, visual, answer on the live map) |
| The 36 blocks on live data | `scripts/live_blocks.py` |

Limits: a query has 20 s of its own time, 200,000 rows read, 25,000 rows in a result, 6 saved results, 3 queries at once. A
job is kept 30 minutes after its last use, 24 jobs a connection, 120 files and 1.5 million characters each.

## What has been checked

- JavaScript unit tests: 460 of 460 pass (December 26).
- Python: 3,270 pass, 3 skipped (December 26).
- In a real browser: all 155 smoke checks, see below; after the last changes the ones that touch them ran again, not all.
- Layer search on questions written for it: the right layer is first for 78% and in the first five for 95% of wordings held
  back from tuning. The same author wrote questions and cards, so real people will probably score lower.
- Stress: every case of step 1 was run; what they found is there.
- A second agent reviewed both batches of changes; its findings are fixed, except the rare one listed in `docs/TODO.md`.

### On a real computer, December 26

Apple M5, its own graphics card, live sources. This settles what step 1 to 5 below could not measure.

- **All 155 smoke checks ran, and each passes** (in groups over the day, not in one last run). 13 failed at first: 12 were older than
  the redesign (the globe opens on the dark street map, 2D and 3D are one button, "Tilt" is "Camera tilt") or expected a map
  without a Cesium key, and were brought up to date. One was a real fault: the Dutch 3D buildings (3DBAG) had moved to an
  archive by a redirect browsers refuse. Fixed. `fleet_models`, `boxes_hold_what_is_in_them` and `boot_sequence` pass here.
- **25,000 rows:** clusters, heat, columns, timeline, labels and shells each drew in 0.1 to 0.2 s. The globe turned
  at 60 frames a second with each of them, no frame longer than 17 ms (on a low battery the laptop caps every page at 30).
- **Queries:** twelve at once in 5.4 s (16,024 satellites 0.8 s); endless and memory-filling code stopped in 8 s, the map alive.
- **All 36 blocks** were drawn and looked at, on made-up rows and with live data (`scripts/live_blocks.py`), at 60 frames a second. Timeline, swipe, the front's slider and the panel of below were dragged; the globe held still.
- **A real AI app** (a mid-sized model with nothing but the copied prompt, from a terminal) did flights India to Japan, reactors
  near quakes, "make it blue" and the air in Delhi, twice: four answers in about two and a half minutes each time. What it
  tripped over was fixed: it is told when a drawing is out of view, how to fetch pictures and where `role` goes, one list of
  what a complete answer holds, and clearer refusals. The last few of these messages came after its second run.
- A drawing has "Fly there" in the MCP card. The view goes to it by itself only when nothing of it is in view, once a job, and never while
  the person follows something, for a change to an earlier drawing, or with `keep_view` (the owner's decision, December 26).

### The 100 questions on the live map, December 26

`scripts/score_live.py` takes each question through the real process with a recipe written by hand: it tests Panopta, not how
well an AI thinks. The review step is passed by the script, so look at its pictures in `scripts/out/questions/`.

- Data 92 of 92, visual 53 of 53, answer 85 of 85. Three sources had nothing to give (no whale heard, World Food Programme silent,
  Energy-Charts not yet read), and each was told as that, never as zero.
- After "Fly there", half of the drawing or more is in view for 46 of 52. The rest lie all around the Earth, or nearly.
- Understanding: Panopta's first guess of the layer 78% (goal 90%, not met), first five 95%. The model that helped to build it read the
  held-back wordings with only Panopta's suggestions: layer 99%, the exact kind 52% (show or find is often a matter of taste),
  the way of working 99%. An independent app has not read them yet.
- Found by looking and fixed: names of quakes given to `raise` as countries drew one of eight and passed; a cloud of ash too small
  to see from afar (now ringed); faint paint without a legend was never judged; "Fly there" landing on empty sea; Clean map leaving the
  dated imagery; and with the live aircraft source down, "none near here" was called complete from reports up to half an hour old.

## What is next, in this order

Steps 1 to 6 were worked through on December 25, in a headless Chromium with software WebGL (SwiftShader) on a cloud machine
that could not reach most live sources (flights, CelesTrak, USGS, air quality, imagery tiles); see above for the same on a real computer. Data came from
`scripts/fixed_globe.py` and 19,799 made-up satellites; frames a second there say little about a real graphics card. What each step found:

### 1. Stress test over the live connection
- [x] Endless loops: `while (true) {}` in a query stops by itself and the query beside it answers; the page's main thread
      never waited more than 20 ms. **A loop that fills memory took the whole tab down** (the map, every drawing, the
      connection). Fixed: queries run in a process of their own (`isolated-worker.js`, `query-host.js`,
      `/live/query-host.html`), and the app is told in words. A query running beside the guilty one fails too, and is told to run again.
- [x] Much data: 19,799 satellites joined with power plants, 25,000 rows saved, then drawn with clusters, heat, columns,
      timeline, labels and shells: each drew in 1 to 3 s. Frames a second could not be measured in software WebGL (the
      measurement timed out), so that number is still owed on a real graphics card. Before the fix below, heat and landscape were
      stopped as "endless loops" while the graphics card was busy.
- [x] Breaking out of both sandboxes: fetch, import, WebSocket, XMLHttpRequest, indexedDB, `Function` through a constructor,
      fake messages to the page, a changed `Object.prototype`, Worker, WebAssembly and very large answers. All refused or
      cut short; nothing reached the network or the page.
- [x] 12 drawings arriving while the map is being cleaned: 6 kept (the limit), the rest refused in words; no canvas or worker left.
- [x] The same `request_id` sent five times at once ran once; the same id with other calls is refused in words.
- [x] **The tab closed, reloaded or put to sleep: the app was told `still_working` for ever.** Fixed (`LOST_SECONDS` in
      `live.py`, `pagehide` in `connect.js`): reload 12 s, closed tab 36 s, then a note asking to share the map again. A page
      that was only asleep finishes the command when it wakes.
- [x] More than 24 jobs, a full scratchpad, a job used after it ended: each refused in words that say what to do. The "no such
      job" message now says jobs end half an hour after their last use, and how to start again.

### 2. Known weak spots
- [x] **Satellites slow in a query:** the cause was the server, not `spot` in `queries.js`. FastAPI's encoder spent about 1 s on
      each 12 MB answer and compression ran at level 9. Answers are now written with `pydantic_core.to_json` and compressed at
      level 6. Twelve at once: about 1.0 to 1.5 s each in the browser, 5.3 s for all twelve, was 13 s each.
- [x] `map.routes` with 25,000 aircraft: 22 ms a frame in Node, was 53 ms (each craft's place and course worked out once).
- [x] New texts: the files the AI app reads were added to `FOR_APPS`; the 11 texts the person sees are in all 14 languages (100%).

### 3. Look at the pictures again
- [x] `every_building_block`: 35 of 36 drew and were looked at; heat and cool read right (dark is little). `orbit` needs
      CelesTrak, which this machine cannot reach. Fixed: a drawing waiting for the graphics card was stopped as an endless loop.
- [~] Straight down and tilted views were seen. Light imagery and real data could not be (no imagery tiles or live sources here).
      Dragged and pressed: the tour's button and a handle of the code's own (new smoke check below). The timeline, swipe, front
      and the panel of below were not dragged by hand.
- [x] Job steps and "Save this job" in the MCP card look right (`scripts/out/job-steps.jpg`). Two steps showed tool names
      ("trace", "measure"); they now read "Check where each number comes from" and "Measure the drawing".

### 4. Real AI apps, start to finish
- [~] No real AI app could be connected here. Each question was played as the app over the live connection, start to finish:
      quakes this week (one round per step), reactors near those quakes (worked, nearest reactors listed), India to Japan
      flights (question and plan pass in one round; the route table is not reachable here, and that was said), Delhi air and
      clouds (sources not reachable here; said honestly, never as zero), make it blue (refine opens, a wrong slot refused in words).
- [x] Refusals that cost an extra round were made plain: the GUIDE's flights example named the wrong ids; "world" as a place was
      refused with a class name; an empty list and a wrong object were refused in Pydantic's words; a drawing the map could not
      measure, had stopped, or the person cleaned away was called empty and cost a round. A place may now be "world", "the view",
      a name or a list of names.
- [x] `scripts/score.py`: held back 76% first and 94% in the first five; open 78% and 96%. No meaning cards were changed, so
      nothing to compare.

### 5. Tests still missing
- [x] `/live/meaning`, `/live/job`, and one command over several trips to the page: `tests/test_live_routes.py`.
- [x] `trace`, `resultsIn`, and what a failed query says about results it had already saved: `tests/js/map-tools.test.mjs`.
- [x] Grips, `fly` and 3D models in the browser: smoke `a_drawing_moves_the_view_only_after_a_press_and_shows_ships_and_satellites_as_models`.
      It found a real fault: a satellite that a query placed itself lost its 3D model (its number is renamed `satellite_number`). Fixed.
- [~] Python: 3,224 pass, 3 skipped. JavaScript: 447 pass (heavy timing tests can miss their limit while a browser runs beside them).
      Smoke, one check at a time (`scripts/smoke.py` has 155): 128 ran, 68 passed, 47 failed and 13 ran past 150 s; the other 27
      (buildings, cameras, imagery) were left, because each only waits on hosts this machine cannot reach. Every check of a
      connected app passes (12). Two of them were behind the job process and were brought up to date: `the_prompt_works_without_mcp_tools`
      now opens a job from the terminal before it draws, and `two_countries_are_one_answer` allows 5% between two drawings of
      aircraft that fly on in between. Nearly all other failures wait on blocked sources (tiles, cameras, live feeds, NOAA,
      WorldPop, NDW, GitHub). Not explained by blocked hosts, and untouched by this work: `new_sidebar_and_styles` (outdated, as
      said), `reference_markers_and_standard_map` (no line under the satellite: `b.high` of undefined), `fleet_models` (the module
      `/static/earth/fleetset.js` is missing), `boxes_hold_what_is_in_them` (the close button of the military box sits 10 px from
      its edge), `boot_sequence` (the loading screen lifts before the view is drawn, in software WebGL). `concise_feature_and_flight_details` passed.

### 6. Documents
- [x] `docs/HANDOFF.md` (a connected MCP client, and a December 25 section), `docs/TODO.md` (what this left open) and
      `docs/CONNECT-THROUGH-MCP.md` (a lost map, queries in their own process, new checks).

## Two agents at once

These two tracks touch different files, so they can run side by side:

- **A, engine:** steps 1, 2 and 5. `app/`, `queries.js`, `query-sandbox.js`, `live.js`, `map-tools.js`, their tests.
- **B, pictures and people:** steps 3 and 4. `sandbox/*.js`, `visuals.js`, `visual-check.js`, `visual-models.js`, `earth.css`.

Changes to `scripts/smoke.py`, `map_tools.py` or `i18n/` go through one of them only. One reviews the other's change before it
is committed.

## How to run and check

```sh
uv run --env-file .env fastapi dev --port 4173      # one server only; it may already be running
node --import ./tests/js/setup.mjs --test 'tests/js/*.test.mjs'
uv run pytest -q
uv run --with playwright==1.58.0 python scripts/smoke.py --only a_job_goes every_building_block
```

To connect: press MCP on the map and copy the prompt. The code in it works once, within five minutes.

## Must stay true

- No AI model, chat or voice inside Panopta. No ready-made drawing styles: a block gives shape and motion, the look is the app's.
- The app's code never reaches the network, the page, files or keys.
- "Show" never moves the person's view. Only their own words, or a press on a drawing's button, do.
- An estimate is called an estimate, a source that is down is never a count of zero, and no number is told without a source.
- Every message a gate gives says what to change, in plain words.
- Never commit `.env`, `.mcp.json`, keys, private paths or personal details. Commit and push only when the owner asks.
