# Panopta: instructions for coding agents

Panopta is a live 3D globe (FastAPI + CesiumJS) of aircraft, ships, satellites, weather, hazards, cameras,
news and imagery, which any MCP client can work. Repo: `github.com/d-sanoj/panopta` (GitHub showed it as public on
December 22, 2026). The default branch is `main`; current work happens on `duetedits_feature`.
Read `docs/HANDOFF.md` for the architecture and current state, and `docs/TODO.md` for the work queue.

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
- What GitHub runs on every push: `.github/workflows/ci.yml` and `security.yml`. After changing an interface text or a
  control, run `scripts/extract_strings.py` and `node scripts/controls_report.mjs`, and commit what they write.
- End to end (server must be running): `uv run --with playwright==1.58.0 python scripts/smoke.py`
  (headless Chromium with GPU flags; prints one line per check and exits non-zero on failure). Add a check
  there for every feature you build. Look at the screenshots it writes to `scripts/out/` before saying a
  visual change works.

## Rules from the owner

1. **The MIT-licensed reference project is a reference, not a template.** Its read-only clone sits next to
   this repo (never inside it; the owner knows where), and is never modified. Never name it in this repo.
   - **Features, data handling and performance work:** read its code first; you may copy, adapt or take
     inspiration from its MIT code and its procedural fleet GLBs (`public/models/`), with credit in
     `THIRD_PARTY_NOTICES.md` (its MIT notice is already there). Fit what you take into Panopta's own structure; never copy the project
     wholesale.
   - **UI and visual design are the owner's call.** Do not copy its layout, styling, HUD look or
     animations. Propose a design (or show its design for comparison) and build what the owner chooses.
   - Do not copy its non-commercial data (the Nepal flood pack) or build on its dead or paid services
     (AISStream, Google Street View, LiveUAMap) without the owner's go-ahead.
2. **Keyless first.** Every feature must work without an account. A key may only add or upgrade
   (document it in `.env.example` and the in-app keys panel).
3. **Never print, log or commit key values.** `.env` is git-ignored. Keep the owner's name, email and
   other personal details out of code, commits and requests to outside services.
4. **Commit or push only when the owner asks.**
5. **Full builds, not patches.** The owner wants reference-level depth and robustness: handle failures of every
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
- `sky.js` is the shared GPU line renderer (`LinePrimitive`), not astronomy; planets live in `planets.js`.
