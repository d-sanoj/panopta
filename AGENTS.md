# Panopta: instructions for coding agents

Panopta is a live 3D globe (FastAPI + CesiumJS) of aircraft, ships, satellites, weather, hazards, cameras,
news and imagery, which any MCP client can work. Panopta has no AI, model or voice of its own, and never gets one back:
its chat box (`ask.js`) only passes what is typed to the MCP client the person connected, and shows its answers.
Repo: `github.com/d-sanoj/panopta`, public. The default branch is `main`; current work happens on `duetedits_feature`.

| Read | For |
|---|---|
| `docs/ARCHITECTURE.md` | How it is built, where things are, traps already found |
| `docs/TODO.md` | The open work |
| `docs/CONNECT-THROUGH-MCP.md` | How a connected app works the map |
| `FEATURES.md`, `DATA_SOURCES.md`, `API_KEYS.md` | What it does, every source with its terms, every key with its cost |

## Run

```sh
uv sync --locked
uv run --env-file .env fastapi dev --port 4173   # the owner's usual command; auto-reloads
```

Open http://localhost:4173 (globe) or /docs (API). Only one server may hold port 4173: if it is
"already in use", a copy is running; do not start a second one.

## Check your work

- Python syntax/imports: `uv run python -c "import app.main"`.
- Every browser module: `for f in app/views/static/earth/*.js; do node --check "$f"; done`.
- Unit tests, no network needed (upstreams are mocked with respx; sockets are blocked): `uv run pytest -q`.
  Coverage: `uv run --with pytest-cov pytest -q --cov=app --cov-report=term-missing`.
- Browser-module unit tests (pure functions; `scene.js` and Cesium are stubbed by the loader hook):
  `node --import ./tests/js/setup.mjs --test 'tests/js/*.test.mjs'`. Add tests there for new pure logic.
- Five files are written by scripts, never by hand. Run the script after such a change and commit what it writes; GitHub fails when
  one is out of date:

  | Changed | Run |
  |---|---|
  | An interface text | `uv run python scripts/extract_strings.py` |
  | A button, switch or other control | `node scripts/controls_report.mjs` |
  | A layer, its source, or a table of `DATA_SOURCES.md` or `THIRD_PARTY_NOTICES.md` | `uv run python scripts/data_sources.py` |
  | A 3D model | `uv run python scripts/model_credits.py` |

- What GitHub runs on every push: `.github/workflows/ci.yml`, `security.yml` and `codeql.yml`. The browser checks there are the names in
  `CORE` in `scripts/smoke.py`: only add one that passes every time without a graphics card and without somebody else's service. One that must read a live service also goes in `LIVE`, where a failure only warns.
- End to end (server must be running): `uv run --with playwright==1.58.0 python scripts/smoke.py`
  (headless Chromium with GPU flags; prints one line per check and exits non-zero on failure). Add a check
  there for every feature you build. Look at the screenshots it writes to `scripts/out/` before saying a
  visual change works. It is heavy: ask the owner before running it on their computer.

## Rules from the owner

1. **UI and visual design are the owner's call.** Propose a design and build what the owner chooses. Never bring in another project's
   layout, styling or name. Code, models or data adapted from elsewhere need a licence that allows it, and their credit in
   `THIRD_PARTY_NOTICES.md` (3D models: `app/views/static/models/CREDITS.md`). Panopta's own code is under the MIT License (`LICENSE`).
   Credit every source, also one that asks for nothing: a layer names it in `sources`, everything else goes in a table of `DATA_SOURCES.md`.
2. **Keyless first.** Every feature must work without an account. A key may only add or upgrade
   (document it in `.env.example`, `app/services/keys.py` and `API_KEYS.md`).
3. **Never print, log or commit key values.** `.env`, `.mcp.json` and `.claude/` are git-ignored and stay so. Keep the owner's name, email and
   other personal details out of code, commits and requests to outside services.
4. **Commit or push only when the owner asks.**
5. **Full builds, not patches.** Handle failures of every
   upstream (timeouts, 429s, HTML error pages, empty answers) and give a readable message, never a crash.
6. Prefer free, documented, public sources; respect their rate limits (cache on the server).
7. Keep the opening view fast and resource use low. Use the splash for the visible terrain and imagery,
   with a bounded wait and a render-on-demand handoff. Load optional feeds, players, and models only
   when their layer or card needs them, and keep viewport and time queries bounded.

## Code conventions

- Backend: FastAPI routers in `app/controllers/`, logic in `app/services/` (feeds in
  `app/services/feeds/`). All routes live under `/api/v1`. Upstream calls go through the shared
  `FeedClient` (`app/services/feeds/http.py`) and its cache (`client.cached`, `client.snapshot`).
  Raise `FeedError` for upstream trouble; routes turn it into a 4xx/5xx JSON `detail`.
- Frontend: plain ES modules, no build step, in `app/views/static/earth/`. Cesium is vendored under
  `app/views/static/vendor/cesium/`. Fetch JSON only through `getJSON` in `net.js`; resolve place names
  only through `resolvePlace` in `net.js`.
- Comments explain why, in plain sentences. Match the existing style; keep files cohesive.
- One yellow, the logo's: `var(--accent)` in CSS, `ACCENT` from `palette.js` in modules.
- `sky.js` is the shared GPU line renderer (`LinePrimitive`), not a picture of the sky.
- Everything that moves on the map takes its position from one place (`motion.js`, `air.js`, `orbit-path.js`), so a symbol, its ring and
  its line never part.

## Documents and pictures

- Keep documents short, in plain words, and true: change them in the same piece of work as the code. No dated reports, handoffs or
  plans in the repository; git keeps the history.
- Pictures and recordings of the documents live in `assets/<document>/` (`assets/readme/`, `assets/features/` …), never in `app/`.
  They are animated WebP, about 1040 px wide, up to about 5 MB, and stand in table columns. Show no keys, prompts with a live code, or
  personal details in them. They are left out of the Docker image.
