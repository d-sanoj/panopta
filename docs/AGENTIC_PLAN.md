# The job process for connected AI apps: what is built, what is next

Start here to continue this work. Read `AGENTS.md` first (the owner's rules), then this file. Branch: `duetedits_feature`.
Written December 25, 2026, after commit `8a775b3`.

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
| Everyday questions and their score | `tests/questions/questions.json`, `scripts/score.py` |

Limits: a query has 20 s of its own time, 200,000 rows read, 25,000 rows in a result, 6 saved results, 3 queries at once. A
job is kept 30 minutes after its last use, 24 jobs a connection, 120 files and 1.5 million characters each.

## What has been checked

- JavaScript unit tests: 440 of 440 pass.
- Python: the full suite ran with one failure, a test that expected the old answer of `see_globe`. It was corrected, and the
  ten test files closest to this work pass (224). **The full suite has not been run again since.**
- In a real browser, with `scripts/smoke.py`: one whole job from the words to the answer, all 36 blocks (each at 30 frames a
  second or more), and four older checks of a connected app. **The rest of the smoke checks have not been run.**
- Layer search on questions written for it: the right layer is first for 76% and in the first five for 94% of wordings held
  back from tuning. The same author wrote questions and cards, so real people will probably score lower.
- Stress: 12 queries at the same time over one connection all came back (one named a layer that does not exist, and was told
  so in words). **The other stress cases below have not been run.**

## What is next, in this order

### 1. Stress test over the live connection
Open the map in a browser, connect, open a proper job (the gates refuse queries without one), then:

- [ ] Endless loops: `while (true) {}` and a loop that fills memory, beside a normal query. Each must stop by itself, the normal
      one must answer, and the map must stay smooth.
- [ ] Much data: all satellites joined with all power plants, 25,000 rows saved, then drawn with clusters, heat, columns,
      timeline, labels and shells. Note the time and frames a second of each.
- [ ] Breaking out of both sandboxes: fetch, import, WebSocket, XMLHttpRequest, indexedDB, `Function` through a constructor,
      fake messages to the page, a changed `Object.prototype`, and very large answers. Nothing may reach the network or the page.
- [ ] 12 drawings arriving while the map is being cleaned. No canvas or worker may be left behind.
- [ ] The same `request_id` sent five times at once. It must run once.
- [ ] The tab closed, reloaded or put to sleep in the middle of a query. The app must get a readable answer soon.
- [ ] More than 24 jobs, a full scratchpad, a job used after 30 minutes.

A client must repeat a call with the same `request_id` while the answer has the code `still_working`.

### 2. Known weak spots
- [ ] **Satellites are slow in a query:** 13 s for 16,040 rows with 12 queries running, while the server needs under 1 s. Not
      explained yet. Look first at `spot` in `queries.js` (`rowOf`), which works out each satellite's position by itself.
- [ ] `map.routes` with 25,000 live aircraft took about 50 ms a frame in Node. The aim is 20 ms.
- [ ] New texts are not translated. `scripts/extract_strings.py` reports 96% for the other languages. Most of the new texts are only read by
      the AI app: add their files to `FOR_APPS` there, then translate what the person sees ("Save this job", its tooltip,
      "Nearest (km)", "Query result" and the like).

### 3. Look at the pictures again
The colors of `heat` and `cool` were turned round (dark is little, bright is much) after the blocks were last looked at.
- [ ] Run `scripts/smoke.py --only every_building_block` and look at each picture in `scripts/out/blocks/`. `BLOCKS=heat,wave`
      in the environment draws only those.
- [ ] See each block with real data, straight down and tilted, over light and dark imagery, and drag what can be dragged
      (timeline, swipe, front, the panel of below, the button of tour).
- [ ] Look at the job steps and the "Save this job" button in the MCP card (`scripts/out/job-steps.jpg`).

### 4. Real AI apps, start to finish
- [ ] Connect one and ask in everyday words: "show me flights from India to Japan", "is it safe to breathe outside in Delhi",
      "where did the ground shake this week", "which reactors are near those quakes", "make it blue", "turn on the clouds".
- [ ] Note each refusal the app did not understand, and make that message clearer. A gate should cost one round, not three.
- [ ] Run `scripts/score.py` before and after changing the meaning cards. Do not tune on the held-back wordings.

### 5. Tests still missing
- [ ] `/live/meaning`, `/live/job`, and a job over several trips to the page in `live.py`.
- [ ] In `map-tools.js`: `trace`, `resultsIn`, and what a failed query says about results it had already saved.
- [ ] Grips, `fly` (only right after a press on the drawing), and 3D models of ships and satellites, in the browser.
- [ ] The full Python suite and the full smoke run. Three smoke checks had trouble before this work: `new_sidebar_and_styles` is outdated,
      `reference_markers_and_standard_map` fails, and `concise_feature_and_flight_details` times out on aerial tiles.

### 6. Documents
- [ ] Bring `docs/HANDOFF.md` (the part on a connected MCP client), `docs/TODO.md` and `docs/CONNECT-THROUGH-MCP.md` up to date.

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
